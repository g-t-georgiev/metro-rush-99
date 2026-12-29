import type { CityRoadGraph, CityRoadNode } from './cityBake';
import { RACE_CHOICES } from './content/raceChoices';
import { DEFAULT_CHECKPOINT_RADIUS_M, type MissionDefinition, SPAWN_HEIGHT_M } from './missions';
import { raceCourse } from './raceGates';
import { type CityRoadEdge, DECK_MIN_Y_M, distanceToEdge, edgesNear, nodeY } from './roadNetwork';
import { findRoadPath, findRoadPathOn, nearestRoadNode } from './roadRoute';

/*
 * A race the player drew on the map: from a start through junctions to a
 * finish, in the open streets. It is driven like the city's own checkpoint
 * races, but is nobody's win: `own` on its mission keeps it out of the garage,
 * the leaderboards and online rooms.
 */

const RULES = RACE_CHOICES.own;

export interface Place {
  x: number;
  z: number;
}

/** A race as drawn and saved. The start is the first stop; a loop ends there as well. */
export interface OwnRace {
  title: string;
  stops: readonly Place[];
  loop: boolean;
  /** Only of a loop. */
  laps: number;
}

/** Why a race cannot be driven as it is drawn. */
export type OwnRaceFault =
  | { why: 'too-few' }
  /** No junction there (any more). */
  | { why: 'no-junction'; stop: number }
  /** Nearer than allowed to the stop before it. */
  | { why: 'too-near'; stop: number }
  /** No road leads there from the stop before it. */
  | { why: 'no-way'; stop: number }
  | { why: 'too-long' }
  /** No straight piece of road for the cars to line up on. */
  | { why: 'no-grid' };

export interface OwnRacePlan {
  mission: MissionDefinition | null;
  fault: OwnRaceFault | null;
  /** The way along the roads as far as it is known, for drawing. */
  way: readonly Place[];
  /** Metres from start to finish, over all laps. */
  lengthM: number;
}

/** Stops were saved in whole metres: a junction this near is the one meant. */
const SAME_JUNCTION_M = 6;
/** The road into and out of the grid may bend by this much, m. */
const GRID_BEND_M = 1;
const GRID_STEP_M = 4;

const apart = (a: Readonly<Place>, b: Readonly<Place>): number => Math.hypot(a.x - b.x, a.z - b.z);

/** Junctions a race can lead through: on the ground, so that a checkpoint is never on the wrong level of an overpass. */
const isStop = (graph: CityRoadGraph, n: Readonly<CityRoadNode>): boolean => n.neighbors.length > 2 && nodeY(n) < DECK_MIN_Y_M && nearestRoadNode(graph, n.x, n.z) === n.id;

function junctionNear(graph: CityRoadGraph, at: Readonly<Place>, withinM: number): CityRoadNode | null {
  let best: CityRoadNode | null = null;
  let bestM = withinM;
  for (const n of graph.nodes) {
    const d = apart(n, at);
    if (d >= bestM || !isStop(graph, n)) continue;
    best = n;
    bestM = d;
  }
  return best;
}

/** The place a tap at (x, z) means: the nearest junction, or null with none about. */
export function ownRaceStop(graph: CityRoadGraph, at: Readonly<Place>): Place | null {
  const n = junctionNear(graph, at, RULES.snapM);
  return n && { x: Math.round(n.x), z: Math.round(n.z) };
}

/** What a route is known by: its best time is kept under this, so another route or number of laps starts afresh. */
export function ownRaceId({ stops, loop, laps }: Omit<OwnRace, 'title'>): string {
  return `own-${stops.map(({ x, z }) => `${Math.round(x)}_${Math.round(z)}`).join('-')}${loop ? `-loop${laps}` : ''}`;
}

const lengthOf = ({ nodes }: CityRoadGraph, ids: readonly number[]): number => ids.slice(1).reduce((m, id, i) => m + apart(nodes[ids[i]], nodes[id]), 0);

/** The roads from one stop to the next: the shortest way, but round the block rather than back to `cameFrom` where that is not much further. */
function wayOn(graph: CityRoadGraph, cameFrom: number, from: number, to: number): number[] {
  const ids = findRoadPath(graph, from, to);
  if (cameFrom < 0 || ids[1] !== cameFrom) return ids;
  const round = findRoadPathOn(graph, cameFrom, from, to);
  const { times, moreM } = RULES.aroundBlock;
  const back = lengthOf(graph, ids);
  return round.length > 0 && lengthOf(graph, round) <= Math.max(back * times, back + moreM) ? round : ids;
}

/** A race worked out on a city's roads: the mission to drive, or what is wrong with it. */
export function planOwnRace(race: OwnRace, graph: CityRoadGraph): OwnRacePlan {
  const nodes: CityRoadNode[] = [];
  const way: Place[] = [];
  const failed = (fault: OwnRaceFault): OwnRacePlan => ({ mission: null, fault, way, lengthM: 0 });
  const { stops, loop } = race;
  const roads: Place[][] = [];
  let cameFrom = -1;
  for (let i = 0; i < stops.length + (loop ? 1 : 0); i++) {
    const stop = i % stops.length;
    const node = junctionNear(graph, stops[stop], SAME_JUNCTION_M);
    if (!node) return failed({ why: 'no-junction', stop });
    if (i > 0) {
      const from = nodes[i - 1];
      if (apart(from, node) < RULES.apartM) return failed({ why: 'too-near', stop });
      const ids = wayOn(graph, cameFrom, from.id, node.id);
      if (ids.length < 2) return failed({ why: 'no-way', stop });
      cameFrom = ids[ids.length - 2];
      const leg = ids.map((id) => ({ x: graph.nodes[id].x, z: graph.nodes[id].z }));
      roads.push(leg);
      way.push(...(i === 1 ? leg : leg.slice(1)));
    }
    nodes.push(node);
  }
  if (nodes.length < 2) return failed({ why: 'too-few' });
  const grid = gridOn(graph, roads[0]);
  if (!grid) return failed({ why: 'no-grid' });

  const laps = loop ? race.laps : 1;
  const mission: MissionDefinition = {
    id: ownRaceId(race),
    title: race.title,
    subtitle: '',
    kind: 'checkpoint',
    own: true,
    timeLimitSec: 0,
    laps,
    hasRivals: true,
    spawn: { x: grid.x, y: SPAWN_HEIGHT_M, z: grid.z, yawRad: grid.yawRad },
    // The very roads it was drawn along: worked out again from where the cars stand, they could begin on a raised road beside.
    roads: [[{ x: grid.x, z: grid.z }, ...roads[0].slice(grid.next)], ...roads.slice(1), ...(laps > 1 ? [roads[0]] : [])],
    checkpoints: nodes.slice(1).map((n, i, all) => ({ x: n.x, z: n.z, radius: DEFAULT_CHECKPOINT_RADIUS_M, label: i === all.length - 1 ? (loop ? 'Start and finish' : 'Finish') : `Checkpoint ${i + 1}` })),
  };
  const { legs, wrap } = raceCourse(mission, graph);
  const lengthM = legs.reduce((sum, l) => sum + l.lengthM, 0) * laps + (wrap ? (wrap.lengthM - legs[0].lengthM) * (laps - 1) : 0);
  return lengthM > RULES.mostM ? { mission: null, fault: { why: 'too-long' }, way, lengthM } : { mission, fault: null, way, lengthM };
}

/** Where the first car stands, facing on: down the road from the start, with room behind it for the others. `next` is the way's next point from there. */
function gridOn(graph: CityRoadGraph, points: readonly Place[]): (Place & { yawRad: number; next: number }) | null {
  const at = [0];
  for (let i = 1; i < points.length; i++) at.push(at[i - 1] + apart(points[i - 1], points[i]));
  const total = at[at.length - 1];
  const pointAt = (m: number): Place => {
    const i = Math.max(1, at.findIndex((d) => d >= m));
    const [a, b] = [points[i - 1], points[i]];
    const t = (m - at[i - 1]) / (at[i] - at[i - 1] || 1);
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  };
  const { behindM, aheadM, withinM, roadM } = RULES.grid;
  for (let m = behindM; m + aheadM <= Math.min(total, withinM); m += GRID_STEP_M) {
    const [back, front, pole] = [pointAt(m - behindM), pointAt(m + aheadM), pointAt(m)];
    const len = apart(back, front);
    const [ux, uz] = [(front.x - back.x) / len, (front.z - back.z) / len];
    const straight = points.every((p, i) => at[i] <= m - behindM || at[i] >= m + aheadM || Math.abs((p.x - back.x) * uz - (p.z - back.z) * ux) < GRID_BEND_M);
    if (!straight || ![back, pole, front].every((p) => wideGround(graph, p, roadM))) continue;
    return { x: pole.x, z: pole.z, yawRad: Math.atan2(-ux, -uz), next: at.findIndex((d) => d > m) };
  }
  return null;
}

/** Whether a place is on a road on the ground, that wide or wider. */
function wideGround({ nodes, edges }: CityRoadGraph, { x, z }: Place, widthM: number): boolean {
  const on: readonly CityRoadEdge[] = edgesNear(nodes, edges ?? [], x, z);
  return on.some((e) => distanceToEdge(nodes, e, x, z) < GRID_BEND_M && e.halfWidth * 2 >= widthM && nodeY(nodes[e.a]) < DECK_MIN_Y_M && nodeY(nodes[e.b]) < DECK_MIN_Y_M);
}
