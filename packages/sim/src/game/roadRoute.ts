import { clamp } from '../engine/math';
import { AGENT_STEP_HEIGHT, boxLocalPoint, StaticBoxCollider, StaticCollider } from '../engine/physics';
import { BoxGrid } from './boxGrid';
import type { CityRoadGraph, CityRoadNode } from './cityBake';
import { type CityRoadEdge, distanceToEdge, edgeHeightAt, roadEdgeKey } from './roadNetwork';
import { lookAtRoadsNear, OpenJunctions } from './roadSearch';
import { withoutPassing } from './shortcutRoads';

export interface RoutePoint {
  x: number;
  z: number;
  /** The road's height there, on a route planned with `RouteHeights`, and which junction it is; the target is none. */
  y?: number;
  node?: number;
}

/** Whether a car could drive straight to a place from where it is. */
export type ClearTo = (x: number, y: number, z: number) => boolean;

/** How many meters longer a stretch of road counts, by its `roadEdgeKey`: one that is blocked or jammed. */
export type RoadTolls = ReadonlyMap<number, number>;

/** How high the road is that a car starts from, and the one the target is on. */
export interface RouteHeights {
  readonly from: number;
  readonly to: number;
  /** The target is somebody to get to: a road they are not on the level of, or a ramp they stand beside, is only the last choice for the end of the way. */
  readonly toTheirLevel?: boolean;
  /** Roads that count as longer than they are. */
  readonly tolls?: RoadTolls;
  /** On roads with shortcuts (`roadsFor`): how many meters one has to save (`shortcutPrice`). */
  readonly shortcutM?: number;
  /**
   * Which way the car is going, if turning round is to count, as this many
   * metres: the route then starts at whichever end of its road is the shorter
   * way in all, or at the junction it is driving to already (`node`), and a
   * new plan does not send the car back for a little less. A way out by the
   * junction to `avoid`, where it could not get on, counts as that much longer.
   * A road the car stands beside with no clear way onto it (`clearTo`) is only the last choice.
   * With `levelM` a road further than this above or below the car is not the one it is on, however near it passes.
   */
  readonly going?: { readonly x: number; readonly z: number; readonly turnRoundM: number; readonly node?: number; readonly avoid?: { readonly node: number; readonly costM: number }; readonly levelM?: number; readonly clearTo?: ClearTo };
}

/**
 * Closes every junction whose centre sits inside something AI cars cannot drive
 * over (a box taller than `AGENT_STEP_HEIGHT`, such as the stunt deck built over
 * the Civic Stadium crossing): the node loses all its links, and its neighbours
 * stop linking to it. Ids stay stable, so `nodes[id]` still works. Returns the
 * closed ids.
 */
export function closeBlockedRoadNodes(nodes: CityRoadNode[], colliders: readonly StaticCollider[]): number[] {
  const closed = new Set<number>();
  // Thin parapet guardrails along raised road edges must never close adjacent forks/junctions.
  const boxes = new BoxGrid(
    colliders.filter((c): c is StaticBoxCollider => c.kind === 'box' && c.max.y > AGENT_STEP_HEIGHT && Math.min(c.max.x - c.min.x, c.max.z - c.min.z) > 0.65),
  );
  for (const node of nodes) {
    for (const c of boxes.near(node.x, node.z)) {
      // Something under a raised junction (a pillar) doesn't block it, nor something high overhead (an overpass or its rail).
      const ny = node.y ?? 0;
      if (ny >= c.max.y || c.min.y > ny + AGENT_STEP_HEIGHT) continue;
      const { x, z } = c.turn ? boxLocalPoint(c.turn, node.x, node.z, { x: 0, z: 0 }) : node;
      if (x >= c.min.x && x <= c.max.x && z >= c.min.z && z <= c.max.z) {
        closed.add(node.id);
        break;
      }
    }
  }
  if (closed.size === 0) return [];
  for (const node of nodes) {
    node.neighbors = closed.has(node.id) ? [] : node.neighbors.filter((n) => !closed.has(n));
  }
  return [...closed];
}

const roadsOnByGraph = new WeakMap<CityRoadGraph, ReadonlySet<number>>();

/** The junctions a driver can go on from without turning round: all but dead ends and the streets that lead only to them. */
export function junctionsWithWaysOn(graph: CityRoadGraph): ReadonlySet<number> {
  const known = roadsOnByGraph.get(graph);
  if (known) return known;
  const { nodes } = graph;
  const left = nodes.map((n) => n.neighbors.length);
  const ends = nodes.filter((n) => left[n.id] < 2).map((n) => n.id);
  for (let at = ends.pop(); at !== undefined; at = ends.pop()) {
    for (const id of nodes[at].neighbors) if (--left[id] === 1) ends.push(id);
  }
  const on = new Set(nodes.filter((n) => left[n.id] > 1).map((n) => n.id));
  roadsOnByGraph.set(graph, on);
  return on;
}

/** A road no further than this above or below somebody is on their level. */
const THEIR_LEVEL_M = 2;
/** With nothing on their level within this far, it is the nearest road after all. */
const THEIR_LEVEL_WITHIN_M = 90;

/** Id of the open road node closest to (x, z), or -1 for an empty graph. With `level`, the height of a road, one about that high, if there is any near. */
export function nearestRoadNode(graph: CityRoadGraph, x: number, z: number, level?: number): number {
  let best = -1;
  let bestDist = Infinity;
  let onLevel = -1;
  let onLevelDist = THEIR_LEVEL_WITHIN_M ** 2;
  for (const node of graph.nodes) {
    if (node.neighbors.length === 0) continue; // closed junction
    const d = (node.x - x) ** 2 + (node.z - z) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = node.id;
    }
    if (level !== undefined && d < onLevelDist && Math.abs((node.y ?? 0) - level) <= THEIR_LEVEL_M) {
      onLevelDist = d;
      onLevel = node.id;
    }
  }
  return onLevel < 0 ? best : onLevel;
}

/**
 * Shortest road path between two nodes (A* over intersections, straight-line
 * heuristic). Returns node ids from `fromId` to `toId` inclusive, or [] when
 * the two are not connected. `wrongWayCost` over 1 makes going against a
 * one-way road count as that many times its length.
 */
export function findRoadPath(graph: CityRoadGraph, fromId: number, toId: number, wrongWayCost = 1, shortcutM = 0): number[] {
  const { nodes } = graph;
  if (!nodes[fromId] || !nodes[toId]) return [];
  if (fromId === toId) return [fromId];
  return searchRoads(graph, [{ id: fromId, cost: 0 }], [{ id: toId, cost: 0 }], wrongWayCost, -1, undefined, undefined, shortcutM);
}

/**
 * Like `findRoadPath`, but not back to `backTo`, the junction the driver comes from, nor through the start again: the
 * way round the block. [] if there is none.
 */
export function findRoadPathOn(graph: CityRoadGraph, backTo: number, fromId: number, toId: number, wrongWayCost = 1, shortcutM = 0): number[] {
  const { nodes } = graph;
  const from = nodes[fromId];
  const starts = from.neighbors.filter((id) => id !== backTo).map((id) => ({ id, cost: Math.hypot(nodes[id].x - from.x, nodes[id].z - from.z) * (from.trafficOut?.includes(id) === false ? wrongWayCost : 1) + priceOf(graph, fromId, id, undefined, shortcutM) }));
  const path = starts.length === 0 ? [] : searchRoads(graph, starts, [{ id: toId, cost: 0 }], wrongWayCost, fromId, undefined, undefined, shortcutM);
  return path.length === 0 ? [] : withoutPassing(graph, [fromId, ...path]);
}

/** A junction a route may start or end at, and what it costs to get there from the car, or from there to the target. */
interface RouteEnd {
  id: number;
  cost: number;
}

/** What a stretch of road costs besides its length: what it is jammed with, and a share of the price at either end of a shortcut. */
function priceOf({ ways }: CityRoadGraph, a: number, b: number, tolls: RoadTolls | undefined, shortcutM: number): number {
  if (!ways && !tolls) return 0;
  const key = roadEdgeKey(a, b);
  const part = ways?.partOf.get(key);
  return (tolls?.get(part?.road ?? key) ?? 0) * (part?.share ?? 1) + (ways?.tolls.get(key) ?? 0) * shortcutM;
}

/** The cheapest way from any of `starts` to any of `goals`; each list holds a few. Never through `closed`, and by `avoid` only if nothing else is less than so much longer. */
function searchRoads(graph: CityRoadGraph, starts: readonly RouteEnd[], goals: readonly RouteEnd[], wrongWayCost: number, closed = -1, avoid?: { readonly node: number; readonly costM: number }, tolls?: RoadTolls, shortcutM = 0): number[] {
  const { nodes } = graph;
  const h = (id: number) => {
    let least = Infinity;
    for (const goal of goals) least = Math.min(least, Math.hypot(nodes[id].x - nodes[goal.id].x, nodes[id].z - nodes[goal.id].z) + goal.cost);
    return least;
  };
  const gScore = new Map<number, number>();
  const cameFrom = new Map<number, number>();
  const open = new OpenJunctions(nodes.length);
  for (const { id, cost } of starts) {
    gScore.set(id, cost);
    open.put(id, cost + h(id));
  }
  /** The best goal reached so far, and what the whole way there costs. */
  let reached = -1;
  let reachedCost = Infinity;

  for (let first = open.take(); first; first = open.take()) {
    const { id: current, f } = first;
    if (f >= reachedCost) break;
    const goal = goals.find((g) => g.id === current);
    if (goal && gScore.get(current)! + goal.cost < reachedCost) {
      reached = current;
      reachedCost = gScore.get(current)! + goal.cost;
      if (goals.length === 1) break;
    }
    const node = nodes[current];
    for (const next of node.neighbors) {
      const n = nodes[next];
      if (!n || next === closed) continue;
      const cost = wrongWayCost > 1 && node.trafficOut && !node.trafficOut.includes(next) ? wrongWayCost : 1;
      const g = (gScore.get(current) ?? Infinity) + Math.hypot(n.x - node.x, n.z - node.z) * cost + (next === avoid?.node ? avoid.costM : 0) + priceOf(graph, current, next, tolls, shortcutM);
      if (g < (gScore.get(next) ?? Infinity)) {
        cameFrom.set(next, current);
        gScore.set(next, g);
        open.put(next, g + h(next));
      }
    }
  }
  if (reached < 0) return [];
  const path = [reached];
  for (let at = cameFrom.get(reached); at !== undefined; at = cameFrom.get(at)) path.push(at);
  return path.reverse();
}

/** A car this near the middle of a road, or nearer, is on it (its sidewalk included). */
const ON_ROAD_M = 14;

/**
 * Waypoints that take a car from (fromX, fromZ) to the target along the roads:
 * the intersections between them, then the target itself. An intersection the
 * car would only have to double back from is dropped at either end, so a car
 * already partway down a street keeps going instead of reversing to its corner.
 * With `heights` both ends are on the road at that height, not on whatever
 * passes nearest over or under them, and the points carry theirs.
 */
export function planRoadRoute(
  graph: CityRoadGraph,
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  wrongWayCost = 1,
  heights?: RouteHeights,
): RoutePoint[] {
  const target: RoutePoint = heights ? { x: toX, z: toZ, y: heights.to } : { x: toX, z: toZ };
  // Both on one road: straight on.
  let startRoad = heights ? roadUnder(graph, { x: fromX, y: heights.from, z: fromZ, facingX: heights.going?.x, facingZ: heights.going?.z }, undefined, heights.going?.levelM, heights.going?.clearTo) : null;
  let endRoad = heights ? ((heights.toTheirLevel && roadOnLevel(graph, { x: toX, y: heights.to, z: toZ })) || roadUnder(graph, { x: toX, y: heights.to, z: toZ })) : null;
  if (startRoad && startRoad === endRoad) return [target];
  if (heights && startRoad && endRoad) {
    // One of them is on a few streets that nothing else leads to: from the nearest road that does, across the ground.
    const piece = roadPieces(graph);
    if (piece[startRoad.a] !== piece[endRoad.a]) {
      if (piece[startRoad.a] !== 0) startRoad = roadUnder(graph, { x: fromX, y: heights.from, z: fromZ }, piece);
      if (piece[endRoad.a] !== 0) endRoad = roadUnder(graph, { x: toX, y: heights.to, z: toZ }, piece);
      if (startRoad && startRoad === endRoad) return [target];
    }
  }
  let ids: number[];
  if (heights?.going && startRoad && endRoad) {
    const { going } = heights;
    const behind = (n: CityRoadNode) => (n.x - fromX) * going.x + (n.z - fromZ) * going.z < 0;
    const starts = openEnds(graph, startRoad, fromX, fromZ);
    for (const end of starts) if (behind(graph.nodes[end.id])) end.cost += going.turnRoundM;
    const ahead = going.node === undefined ? undefined : graph.nodes[going.node];
    if (ahead && ahead.neighbors.length > 0) {
      const cost = Math.hypot(ahead.x - fromX, ahead.z - fromZ);
      const same = starts.find((end) => end.id === ahead.id);
      if (same) same.cost = cost;
      else starts.push({ id: ahead.id, cost });
    }
    for (const end of starts) if (end.id === going.avoid?.node) end.cost += going.avoid.costM;
    ids = searchRoads(graph, starts, openEnds(graph, endRoad, toX, toZ), wrongWayCost, -1, going.avoid, heights.tolls, heights.shortcutM);
  } else {
    const startId = startRoad ? nearerEnd(graph, startRoad, fromX, fromZ) : nearestRoadNode(graph, fromX, fromZ);
    const endId = endRoad ? nearerEnd(graph, endRoad, toX, toZ) : nearestRoadNode(graph, toX, toZ);
    if (startId < 0 || endId < 0) return [target];
    ids = findRoadPath(graph, startId, endId, wrongWayCost, heights?.shortcutM);
  }
  if (ids.length === 0) return [target];
  ids = withoutPassing(graph, ids);

  const points: RoutePoint[] = ids.map((id) => {
    const { x, z, y = 0 } = graph.nodes[id];
    return heights ? { x, z, y, node: id } : { x, z };
  });
  const dist = (a: RoutePoint, b: RoutePoint) => Math.hypot(a.x - b.x, a.z - b.z);

  // Already on the road between the first two corners: head straight for the second.
  // From beside it that line could run through a building.
  const from = { x: fromX, z: fromZ };
  if (points.length >= 2 && dist(from, points[1]) < dist(points[0], points[1]) && distanceToLine(points[0], points[1], from) < ON_ROAD_M) points.shift();
  // The target sits between the last two corners: stop at it rather than overshoot.
  const n = points.length;
  if (n >= 2 && dist(points[n - 2], target) < dist(points[n - 2], points[n - 1])) points.pop();

  points.push(target);
  return points;
}

/** How far `p` is from the straight line between `a` and `b`. */
function distanceToLine(a: RoutePoint, b: RoutePoint, p: RoutePoint): number {
  const [dx, dz] = [b.x - a.x, b.z - a.z];
  return Math.abs((p.x - a.x) * dz - (p.z - a.z) * dx) / (Math.hypot(dx, dz) || 1);
}

/** A driver to guide: where the car is, and which way it faces on the plan (need not be a unit vector). */
export interface GuidedCar {
  readonly x: number;
  /** The height of the road surface under the car, near enough. */
  readonly y: number;
  readonly z: number;
  readonly facingX: number;
  readonly facingZ: number;
}

/** Turning round costs a driver about as much as this many metres of road. */
const TURN_ROUND_M = 40;
/** A road this much higher or lower counts as one that much further to the side, times this. */
const OTHER_LEVEL_WEIGHT = 4;
/** Without a road between them, two roads differ in height by less than this. */
const ACROSS_GROUND_M = 1.5;
/** So many roads are looked at for a clear way onto them; with none, it is the nearest. */
const ONTO_TRIES = 12;
/** Where along a road a car beside it could drive onto it, m from the nearest place. */
const ONTO_ROAD_M = [0, 12, -12] as const;
/** A raised road's edge higher than this is no way onto it. */
export const RAMP_SIDE_M = 0.6;
/** A road square to the way the car faces counts as one this much further off, so crossing a junction keeps to the road driven. */
const CROSSWISE_M = 4;

type OnRoad = Pick<GuidedCar, 'x' | 'y' | 'z'> & Partial<GuidedCar>;

/** The road the car is on: the nearest at its own height, along the way it faces, if that is known, where several meet. */
function roadUnder(graph: CityRoadGraph, car: OnRoad, piece?: readonly number[], levelM = Infinity, clearTo?: ClearTo): CityRoadEdge | null {
  let found: { road: CityRoadEdge | null; withinM: number } = { road: null, withinM: Infinity };
  const near: NearRoad[] = [];
  lookAtRoadsNear(graph, car.x, car.z, (roads) => {
    near.length = 0;
    found = nearestOf(graph, roads, car, piece, levelM, clearTo && near);
    return found.withinM;
  });
  if (!clearTo) return found.road;
  const { nodes } = graph;
  return (near.find(({ e, beside }) => beside === 0 || canGetOnto(nodes[e.a], nodes[e.b], car, clearTo)) ?? near[0])?.e ?? null;
}

/** The nearest road on somebody's level that they could drive onto from where they are, or null if there is none near. */
function roadOnLevel(graph: CityRoadGraph, at: Pick<GuidedCar, 'x' | 'y' | 'z'>): CityRoadEdge | null {
  const road = roadUnder(graph, at, undefined, THEIR_LEVEL_M);
  return road && distanceToEdge(graph.nodes, road, at.x, at.z) - road.halfWidth < THEIR_LEVEL_WITHIN_M ? road : null;
}

interface NearRoad {
  e: CityRoadEdge;
  score: number;
  beside: number;
}

/** The best of `roads` for `roadUnder`, and how near another would have to be to change that. With `near` the best few go in there instead, to be looked at more closely, as that takes time. */
function nearestOf(graph: CityRoadGraph, roads: readonly CityRoadEdge[], car: OnRoad, piece: readonly number[] | undefined, levelM: number, near?: NearRoad[]): { road: CityRoadEdge | null; withinM: number } {
  const { nodes } = graph;
  const { facingX = 0, facingZ = 0 } = car;
  const facing = Math.hypot(facingX, facingZ);
  let best: CityRoadEdge | null = null;
  let bestScore = Infinity;
  for (const e of roads) {
    // Across the ground there is no way up or down.
    if (piece && (piece[e.a] !== 0 || Math.abs(edgeHeightAt(nodes, e, car.x, car.z) - car.y) > ACROSS_GROUND_M)) continue;
    const beside = Math.max(0, distanceToEdge(nodes, e, car.x, car.z) - e.halfWidth);
    if (beside >= (near ? (near[ONTO_TRIES - 1]?.score ?? Infinity) : bestScore)) continue;
    const [a, b] = [nodes[e.a], nodes[e.b]];
    if (a.neighbors.length === 0 && b.neighbors.length === 0) continue; // closed at both ends
    const along = facing > 0 ? Math.abs((b.x - a.x) * facingX + (b.z - a.z) * facingZ) / ((Math.hypot(b.x - a.x, b.z - a.z) || 1) * facing) : 1;
    const apart = Math.abs(edgeHeightAt(nodes, e, car.x, car.z) - car.y);
    // Beside a ramp there is no way up its side.
    if (apart > (beside > 0 ? Math.min(levelM, RAMP_SIDE_M) : levelM) && levelM < Infinity) continue;
    const score = beside + apart * OTHER_LEVEL_WEIGHT + (1 - along) * CROSSWISE_M;
    if (near) {
      const at = near.findIndex((n) => n.score > score);
      if (at >= 0 || near.length < ONTO_TRIES) near.splice(at < 0 ? near.length : at, 0, { e, score, beside });
      if (near.length > ONTO_TRIES) near.pop();
    } else if (score < bestScore) {
      bestScore = score;
      best = e;
    }
  }
  return { road: best, withinM: near ? (near[ONTO_TRIES - 1]?.score ?? Infinity) : bestScore };
}

/** Whether there is a clear way onto the road from `a` to `b`: to the nearest place on it, or one a little to either side of that. */
function canGetOnto(a: CityRoadNode, b: CityRoadNode, car: Pick<GuidedCar, 'x' | 'z'>, clearTo: ClearTo): boolean {
  const [dx, dy, dz] = [b.x - a.x, (b.y ?? 0) - (a.y ?? 0), b.z - a.z];
  const length = Math.hypot(dx, dz) || 1;
  const at = clamp(((car.x - a.x) * dx + (car.z - a.z) * dz) / length, 0, length);
  return ONTO_ROAD_M.some((m) => {
    const t = clamp(at + m, 0, length) / length;
    return clearTo(a.x + dx * t, (a.y ?? 0) + dy * t, a.z + dz * t);
  });
}

/** The beginning of the road by which a car comes to the junction `toNode`: the other end of the nearest one that leads there. */
export function roadStartBefore({ nodes }: CityRoadGraph, car: Pick<GuidedCar, 'x' | 'y' | 'z'>, toNode: number): RoutePoint | null {
  const to = nodes[toNode];
  let best: CityRoadNode | null = null;
  let bestOff = Infinity;
  for (const id of to.neighbors) {
    const a = nodes[id];
    const [dx, dz] = [to.x - a.x, to.z - a.z];
    const t = clamp(((car.x - a.x) * dx + (car.z - a.z) * dz) / (dx * dx + dz * dz || 1), 0, 1);
    const y = (a.y ?? 0) + ((to.y ?? 0) - (a.y ?? 0)) * t;
    const off = Math.hypot(a.x + dx * t - car.x, a.z + dz * t - car.z) + Math.abs(y - car.y) * OTHER_LEVEL_WEIGHT;
    if (off >= bestOff) continue;
    best = a;
    bestOff = off;
  }
  return best && { x: best.x, z: best.z, y: best.y ?? 0, node: best.id };
}

const piecesOf = new WeakMap<CityRoadGraph, number[]>();

/** Which connected piece of the network each junction is in: 0 for the largest, -1 for a closed one. */
function roadPieces(graph: CityRoadGraph): readonly number[] {
  let piece = piecesOf.get(graph);
  if (piece) return piece;
  const { nodes } = graph;
  piece = nodes.map(() => -1);
  const sizes: number[] = [];
  for (const start of nodes) {
    if (piece[start.id] >= 0 || start.neighbors.length === 0) continue;
    const here = sizes.length;
    const open = [start.id];
    piece[start.id] = here;
    let size = 0;
    for (let id = open.pop(); id !== undefined; id = open.pop()) {
      size++;
      for (const next of nodes[id].neighbors) {
        if (piece[next] !== -1) continue;
        piece[next] = here;
        open.push(next);
      }
    }
    sizes.push(size);
  }
  const largest = sizes.indexOf(Math.max(...sizes));
  piece = piece.map((k) => (k === largest ? 0 : k === 0 ? largest : k));
  piecesOf.set(graph, piece);
  return piece;
}

/** Like `nearestRoadNode`, but of the road at height `y`, not of one over or under it. */
export function nearestNodeAt(graph: CityRoadGraph, x: number, y: number, z: number): number {
  const road = roadUnder(graph, { x, y, z });
  return road ? nearerEnd(graph, road, x, z) : nearestRoadNode(graph, x, z);
}

/** The ends of a road that are not closed, and how far each is from (x, z). */
function openEnds({ nodes }: CityRoadGraph, road: CityRoadEdge, x: number, z: number): RouteEnd[] {
  return [road.a, road.b].filter((id) => nodes[id].neighbors.length > 0).map((id) => ({ id, cost: Math.hypot(nodes[id].x - x, nodes[id].z - z) }));
}

/** The end of a road nearer to (x, z) that is not closed. */
function nearerEnd({ nodes }: CityRoadGraph, road: CityRoadEdge, x: number, z: number): number {
  const [a, b] = [nodes[road.a], nodes[road.b]];
  if (a.neighbors.length === 0) return b.id;
  if (b.neighbors.length === 0) return a.id;
  return Math.hypot(a.x - x, a.z - z) <= Math.hypot(b.x - x, b.z - z) ? a.id : b.id;
}

/**
 * The route line on the player's map: waypoints from the road the car is on to
 * the target. `planRoadRoute` starts at the nearest junction, which can be
 * behind the car, on the next street or on the bridge overhead; this goes to
 * whichever end of the car's own road is the shorter way, counting a turn round.
 */
export function planGuideRoute(graph: CityRoadGraph, car: GuidedCar, toX: number, toZ: number): RoutePoint[] {
  const { nodes } = graph;
  const road = roadUnder(graph, car);
  const endId = nearestRoadNode(graph, toX, toZ);
  if (!road || endId < 0) return planRoadRoute(graph, car.x, car.z, toX, toZ);
  const target = { x: toX, z: toZ };
  const turn = (to: RoutePoint) => ((to.x - car.x) * car.facingX + (to.z - car.z) * car.facingZ < 0 ? TURN_ROUND_M : 0);

  let best: RoutePoint[] | null = null;
  let bestCost = Infinity;
  const offer = (points: RoutePoint[]) => {
    let cost = turn(points[0]);
    let at: RoutePoint = car;
    for (const p of points) {
      cost += Math.hypot(p.x - at.x, p.z - at.z);
      at = p;
    }
    if (cost < bestCost) {
      bestCost = cost;
      best = points;
    }
  };
  // The target is on this very road.
  if ((endId === road.a || endId === road.b) && distanceToEdge(nodes, road, toX, toZ) < road.halfWidth) offer([target]);
  for (const id of [road.a, road.b]) {
    const points: RoutePoint[] = findRoadPath(graph, id, endId).map((n) => ({ x: nodes[n].x, z: nodes[n].z }));
    if (points.length === 0) continue;
    // The target sits between the last two corners: stop at it rather than overshoot.
    const [before, last] = points.slice(-2);
    if (last && Math.hypot(before.x - toX, before.z - toZ) < Math.hypot(before.x - last.x, before.z - last.z)) points.pop();
    offer([...points, target]);
  }
  return best ?? [target];
}

/**
 * True when nothing AI cars cannot drive over (a box taller than
 * `AGENT_STEP_HEIGHT`) stands on the straight line from (x0, z0) to (x1, z1).
 * `lowY` and `highY` are the road's height at its lower and higher end. A 2D
 * slab test on the box footprints; allocation-free.
 */
export const HEAD_ROOM_M = 2.2;
const losLocal = { x: 0, z: 0 };

export function lineOfSightClear(
  colliders: readonly StaticCollider[],
  ax: number,
  az: number,
  x1: number,
  z1: number,
  lowY = 0,
  highY = lowY,
): boolean {
  const adx = x1 - ax;
  const adz = z1 - az;
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    if (c.kind !== 'box' || c.max.y <= lowY + AGENT_STEP_HEIGHT || c.min.y > highY + HEAD_ROOM_M) continue;
    // A turned box: test the line in the box's own frame.
    let x0 = ax;
    let z0 = az;
    let dx = adx;
    let dz = adz;
    if (c.turn) {
      boxLocalPoint(c.turn, ax, az, losLocal);
      x0 = losLocal.x;
      z0 = losLocal.z;
      dx = adx * c.turn.cos - adz * c.turn.sin;
      dz = adx * c.turn.sin + adz * c.turn.cos;
    }
    let tmin = 0;
    let tmax = 1;
    if (Math.abs(dx) < 1e-9) {
      if (x0 < c.min.x || x0 > c.max.x) continue;
    } else {
      let t1 = (c.min.x - x0) / dx;
      let t2 = (c.max.x - x0) / dx;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) continue;
    }
    if (Math.abs(dz) < 1e-9) {
      if (z0 < c.min.z || z0 > c.max.z) continue;
    } else {
      let t1 = (c.min.z - z0) / dz;
      let t2 = (c.max.z - z0) / dz;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) continue;
    }
    return false;
  }
  return true;
}
