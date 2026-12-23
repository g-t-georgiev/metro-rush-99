import { AGENT_STEP_HEIGHT, boxLocalPoint, StaticBoxCollider, StaticCollider } from '../engine/physics';
import { BoxGrid } from './boxGrid';
import type { CityRoadGraph, CityRoadNode } from './cityBake';

export interface RoutePoint {
  x: number;
  z: number;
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

/** Id of the open road node closest to (x, z), or -1 for an empty graph. */
export function nearestRoadNode(graph: CityRoadGraph, x: number, z: number): number {
  let best = -1;
  let bestDist = Infinity;
  for (const node of graph.nodes) {
    if (node.neighbors.length === 0) continue; // closed junction
    const d = (node.x - x) ** 2 + (node.z - z) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = node.id;
    }
  }
  return best;
}

/**
 * Shortest road path between two nodes (A* over intersections, straight-line
 * heuristic). Returns node ids from `fromId` to `toId` inclusive, or [] when
 * the two are not connected. `wrongWayCost` over 1 makes going against a
 * one-way road count as that many times its length.
 */
export function findRoadPath(graph: CityRoadGraph, fromId: number, toId: number, wrongWayCost = 1): number[] {
  const { nodes } = graph;
  const goal = nodes[toId];
  if (!nodes[fromId] || !goal) return [];
  if (fromId === toId) return [fromId];

  const h = (id: number) => Math.hypot(nodes[id].x - goal.x, nodes[id].z - goal.z);
  const gScore = new Map<number, number>([[fromId, 0]]);
  const cameFrom = new Map<number, number>();
  const open = new Set<number>([fromId]);
  const fScore = new Map<number, number>([[fromId, h(fromId)]]);

  while (open.size > 0) {
    // The grid has a few dozen nodes, so a linear scan beats a heap here.
    let current = -1;
    let currentF = Infinity;
    for (const id of open) {
      const f = fScore.get(id) ?? Infinity;
      if (f < currentF) {
        currentF = f;
        current = id;
      }
    }
    if (current === toId) {
      const path = [current];
      while (cameFrom.has(current)) {
        current = cameFrom.get(current)!;
        path.push(current);
      }
      return path.reverse();
    }
    open.delete(current);
    const node = nodes[current];
    for (const next of node.neighbors) {
      const n = nodes[next];
      if (!n) continue;
      const cost = wrongWayCost > 1 && node.trafficOut && !node.trafficOut.includes(next) ? wrongWayCost : 1;
      const g = (gScore.get(current) ?? Infinity) + Math.hypot(n.x - node.x, n.z - node.z) * cost;
      if (g < (gScore.get(next) ?? Infinity)) {
        cameFrom.set(next, current);
        gScore.set(next, g);
        fScore.set(next, g + h(next));
        open.add(next);
      }
    }
  }
  return [];
}

/**
 * Waypoints that take a car from (fromX, fromZ) to the target along the roads:
 * the intersections between them, then the target itself. An intersection the
 * car would only have to double back from is dropped at either end, so a car
 * already partway down a street keeps going instead of reversing to its corner.
 */
export function planRoadRoute(
  graph: CityRoadGraph,
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  wrongWayCost = 1,
): RoutePoint[] {
  const target = { x: toX, z: toZ };
  const startId = nearestRoadNode(graph, fromX, fromZ);
  const endId = nearestRoadNode(graph, toX, toZ);
  if (startId < 0 || endId < 0) return [target];
  const ids = findRoadPath(graph, startId, endId, wrongWayCost);
  if (ids.length === 0) return [target];

  const points: RoutePoint[] = ids.map((id) => ({ x: graph.nodes[id].x, z: graph.nodes[id].z }));
  const dist = (a: RoutePoint, b: RoutePoint) => Math.hypot(a.x - b.x, a.z - b.z);

  // Already between the first two corners: head straight for the second.
  const from = { x: fromX, z: fromZ };
  if (points.length >= 2 && dist(from, points[1]) < dist(points[0], points[1])) points.shift();
  // The target sits between the last two corners: stop at it rather than overshoot.
  const n = points.length;
  if (n >= 2 && dist(points[n - 2], target) < dist(points[n - 2], points[n - 1])) points.pop();

  points.push(target);
  return points;
}

/**
 * True when nothing AI cars cannot drive over (a box taller than
 * `AGENT_STEP_HEIGHT`) stands on the straight line from (x0, z0) to (x1, z1).
 * A 2D slab test on the box footprints; allocation-free.
 */
const losLocal = { x: 0, z: 0 };

export function lineOfSightClear(
  colliders: readonly StaticCollider[],
  ax: number,
  az: number,
  x1: number,
  z1: number,
): boolean {
  const adx = x1 - ax;
  const adz = z1 - az;
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    if (c.kind !== 'box' || c.max.y <= AGENT_STEP_HEIGHT || c.min.y > 2.2) continue;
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
