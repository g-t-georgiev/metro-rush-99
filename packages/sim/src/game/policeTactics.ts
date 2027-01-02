import { atHeat, type PoliceTuning } from '@metro/content';
import { flatLength } from '../engine/math';
import type { CityRoadNode } from './cityBake';
import type { CityRoadEdge } from './roadNetwork';
import { POLICE_TUNING } from './content/policeTuning';

/*
 * Police tactics from the spec: "Uses aggressive ramming and roadblock
 * tactics." Pure geometry, so PolicePursuitSystem and tests share it.
 */

/** The block sits at least this far before the middle of the junction it guards. */
const BLOCK_BEFORE_JUNCTION_M = 18;
/** Away from junctions it keeps this far from either end of the road piece. */
const BLOCK_FROM_END_M = 9;
/** Someone this far outside a road is not on it. */
const OFF_ROAD_M = 2;
/** The player drives along a road if they go within about 45 degrees of its way. */
const ALONG_ROAD_DOT = 0.7;
/** A road that turns more than about 50 degrees at a junction is not the same street any more. */
const SAME_STREET_DOT = 0.64;
/** Half of a road's width where the graph does not say (a bare grid). */
const DEFAULT_HALF_WIDTH_M = 10;

export interface RoadblockSite {
  x: number;
  z: number;
  /** Height of the road there. */
  y?: number;
  /** Unit direction the player is travelling along the road. */
  dirX: number;
  dirZ: number;
  /** Half the road's width there. */
  halfWidth?: number;
}

export interface RoadblockSlot {
  x: number;
  z: number;
  headingRad: number;
}

type RoadGraph = Readonly<{ nodes: readonly CityRoadNode[]; edges?: readonly CityRoadEdge[] }>;

/** The road the player is driving along, as the junction behind and the one ahead. */
export function roadUnder(graph: RoadGraph, x: number, y: number, z: number, ux: number, uz: number): { from: CityRoadNode; to: CityRoadNode } | null {
  const { nodes, edges } = graph;
  let best: { from: CityRoadNode; to: CityRoadNode } | null = null;
  let bestOff = Infinity;
  const consider = (A: CityRoadNode, B: CityRoadNode, halfWidth: number): void => {
    const dx = B.x - A.x;
    const dz = B.z - A.z;
    const len = flatLength(dx, dz) || 1;
    const dot = (dx * ux + dz * uz) / len;
    if (Math.abs(dot) < ALONG_ROAD_DOT) return;
    const along = ((x - A.x) * dx + (z - A.z) * dz) / len;
    if (along < -halfWidth || along > len + halfWidth) return;
    const off = Math.abs((x - A.x) * dz - (z - A.z) * dx) / len;
    if (off > halfWidth + OFF_ROAD_M || off >= bestOff) return;
    const t = Math.max(0, Math.min(1, along / len));
    if (Math.abs((A.y ?? 0) + ((B.y ?? 0) - (A.y ?? 0)) * t - y) > 2.5) return;
    bestOff = off;
    best = dot > 0 ? { from: A, to: B } : { from: B, to: A };
  };
  if (edges) for (const e of edges) consider(nodes[e.a], nodes[e.b], e.halfWidth);
  else for (const n of nodes) for (const k of n.neighbors) if (n.id < k) consider(n, nodes[k], DEFAULT_HALF_WIDTH_M);
  return best;
}

/**
 * Where to block the road the player is driving down: it follows that street,
 * bends included, and stops short of the first junction far enough ahead, or
 * part way along a long road without one. Null when the player is off the road
 * or not moving, or the street ends or turns off too soon.
 *
 * With a `way` it goes by what is known of the player instead: `turnAt` says how
 * they will go on from `at`, coming from `from` (null: straight on, as far as
 * anybody knows). The block stands somewhere after the first such turn, at the
 * first place that `fits`, or nowhere.
 */
export function pickRoadblockSite(
  graph: RoadGraph,
  player: Readonly<{ x: number; y?: number; z: number }>,
  moveX: number,
  moveZ: number,
  tuning: Readonly<PoliceTuning['roadblock']> = POLICE_TUNING.roadblock,
  way?: Readonly<{ turnAt: (from: CityRoadNode, at: CityRoadNode) => CityRoadNode | null; fits: (site: RoadblockSite) => boolean }>,
): RoadblockSite | null {
  const speed = flatLength(moveX, moveZ);
  if (speed < 1e-3) return null;
  const { nodes, edges } = graph;
  const road = roadUnder(graph, player.x, player.y ?? 0, player.z, moveX / speed, moveZ / speed);
  if (!road) return null;
  let { from, to } = road;
  const len0 = flatLength(to.x - from.x, to.z - from.z) || 1;
  // Metres of road from the player to the start of this piece (behind them at first).
  let start = -((player.x - from.x) * (to.x - from.x) + (player.z - from.z) * (to.z - from.z)) / len0;
  // The block goes no nearer than this; not before the turn.
  let least = way ? Infinity : -Infinity;
  while (start < tuning.maxAheadM) {
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const len = flatLength(dx, dz) || 1;
    const end = start + len;
    const junction = to.neighbors.length > 2;
    // Before a junction in reach, or else as soon as the road piece allows.
    let at = end - BLOCK_BEFORE_JUNCTION_M;
    if (!junction || end < tuning.minAheadM || end > tuning.maxAheadM) at = Math.max(tuning.minAheadM, start + BLOCK_BEFORE_JUNCTION_M);
    const room = junction && at === end - BLOCK_BEFORE_JUNCTION_M ? at >= start + BLOCK_FROM_END_M : at <= end - (junction ? BLOCK_BEFORE_JUNCTION_M : BLOCK_FROM_END_M);
    if (room && at >= least && end >= tuning.minAheadM && at <= tuning.maxAheadM) {
      const t = (at - start) / len;
      const edge = edges?.find((e) => (e.a === from.id && e.b === to.id) || (e.a === to.id && e.b === from.id));
      const site: RoadblockSite = {
        x: from.x + dx * t,
        z: from.z + dz * t,
        y: (from.y ?? 0) + ((to.y ?? 0) - (from.y ?? 0)) * t,
        dirX: dx / len,
        dirZ: dz / len,
        halfWidth: edge?.halfWidth ?? DEFAULT_HALF_WIDTH_M,
      };
      if (!way || way.fits(site)) return site;
    }
    // On along the same street.
    let next: CityRoadNode | null = way && junction ? way.turnAt(from, to) : null;
    if (next) least = end + BLOCK_BEFORE_JUNCTION_M;
    next ??= straightOn(nodes, from, to);
    if (!next) return null;
    start = end;
    from = to;
    to = next;
  }
  return null;
}

/** The same street beyond `at` for one who comes from `from`; null where it ends or only others lead on. */
function straightOn(nodes: readonly CityRoadNode[], from: CityRoadNode, at: CityRoadNode): CityRoadNode | null {
  const dx = at.x - from.x;
  const dz = at.z - from.z;
  const len = flatLength(dx, dz) || 1;
  let next: CityRoadNode | null = null;
  let bestDot = SAME_STREET_DOT;
  for (const k of at.neighbors) {
    const n = nodes[k];
    if (!n || k === from.id) continue;
    const nx = n.x - at.x;
    const nz = n.z - at.z;
    const dot = (nx * dx + nz * dz) / ((flatLength(nx, nz) || 1) * len);
    if (dot > bestDot) {
      bestDot = dot;
      next = n;
    }
  }
  return next;
}

/** A junction on the street somebody drives along, and how far down it. */
export interface JunctionAhead {
  readonly node: CityRoadNode;
  readonly alongM: number;
  /** The way the street comes to it. */
  readonly dirX: number;
  readonly dirZ: number;
}

/** Lower than this a road lies on the ground, m. */
const GROUND_M = 0.3;
/** A street that leaves a junction at more than about 45 degrees to the player's crosses it (the cosine). */
const SIDE_STREET_DOT = 0.7;
/** A street is drawn in no more pieces than this over the distances looked at. */
const MOST_PIECES = 80;

/** The junctions down the street from (x, z) on, the nearest first, bends included: as far as anybody can tell who does not know where the driver will turn. */
export function junctionsAhead(nodes: readonly CityRoadNode[], road: Readonly<{ from: CityRoadNode; to: CityRoadNode }>, x: number, z: number, maxM: number): JunctionAhead[] {
  const found: JunctionAhead[] = [];
  let { from, to } = road;
  let alongM = -((x - from.x) * (to.x - from.x) + (z - from.z) * (to.z - from.z)) / (flatLength(to.x - from.x, to.z - from.z) || 1);
  for (let i = 0; i < MOST_PIECES; i++) {
    const len = flatLength(to.x - from.x, to.z - from.z) || 1;
    alongM += len;
    if (alongM > maxM) break;
    if (to.neighbors.length > 2) found.push({ node: to, alongM, dirX: (to.x - from.x) / len, dirZ: (to.z - from.z) / len });
    const next = straightOn(nodes, from, to);
    if (!next) break;
    [from, to] = [to, next];
  }
  return found;
}

/** Where a car stands `m` down each street that crosses the player's at a junction ahead, facing the junction; only on the ground. */
export function sideStreetSpots(nodes: readonly CityRoadNode[], { node, dirX, dirZ }: JunctionAhead, m: number): PatrolPose[] {
  const spots: PatrolPose[] = [];
  if ((node.y ?? 0) >= GROUND_M) return spots;
  for (const k of node.neighbors) {
    let [from, to] = [node, nodes[k]];
    const len = flatLength(to.x - from.x, to.z - from.z) || 1;
    if (Math.abs((to.x - from.x) * dirX + (to.z - from.z) * dirZ) / len > SIDE_STREET_DOT) continue;
    let leftM = m;
    for (let i = 0; i < MOST_PIECES; i++) {
      const pieceM = flatLength(to.x - from.x, to.z - from.z) || 1;
      if ((to.y ?? 0) >= GROUND_M) break;
      if (leftM <= pieceM) {
        const [dx, dz] = [(to.x - from.x) / pieceM, (to.z - from.z) / pieceM];
        spots.push({ x: from.x + dx * leftM, y: from.y ?? 0, z: from.z + dz * leftM, headingRad: Math.atan2(dx, dz) });
        break;
      }
      leftM -= pieceM;
      const next = straightOn(nodes, from, to);
      if (!next) break;
      [from, to] = [to, next];
    }
  }
  return spots;
}

/** How far the player has driven past a roadblock (negative while still approaching). */
export function distancePastRoadblock(site: Readonly<RoadblockSite>, playerX: number, playerZ: number): number {
  return (playerX - site.x) * site.dirX + (playerZ - site.z) * site.dirZ;
}

/** Whether a cop at the roadblock, who sees the player, has no more reason to wait there: they are past, have turned round or have stopped. */
export function leavesRoadblock(
  site: Readonly<RoadblockSite>,
  player: Readonly<{ x: number; z: number }>,
  velocity: Readonly<{ x: number; z: number }>,
  tuning: Readonly<PoliceTuning> = POLICE_TUNING,
): boolean {
  const { joinPastM, joinStopM, joinTurnM } = tuning.roadblock;
  if (distancePastRoadblock(site, player.x, player.z) > joinPastM) return true;
  const dist = flatLength(player.x - site.x, player.z - site.z);
  if (dist < joinStopM && flatLength(velocity.x, velocity.z) < tuning.bust.speedMs) return true;
  return dist < joinTurnM && velocity.x * site.dirX + velocity.z * site.dirZ < -tuning.bust.speedMs;
}

export type PoliceRole = 'patrol' | 'primary' | 'flanker' | 'blocker' | 'interceptor';

export interface ChaseRoleCandidate {
  id: number;
  dist: number;
  inSight: boolean;
  /** The place in the team a special car takes, ahead of the usual ones. */
  wants?: 'behind' | 'beside';
}

/**
 * How hot a chase is, from how many cops are on it, how long it has lasted, the
 * player's speed and recent contact: 0 is no chase, and `heat` says how many
 * levels there are above 1.
 */
export function computeHeatLevel(
  chasingCount: number,
  chaseAgeSec: number,
  playerSpeedMs: number,
  recentImpact: boolean,
  heat: Readonly<PoliceTuning['heat']> = POLICE_TUNING.heat,
): number {
  if (chasingCount <= 0) return 0;
  for (let i = heat.afterSec.length - 1; i >= 0; i--) {
    if (chaseAgeSec >= heat.afterSec[i] || chasingCount >= heat.cops[i] || (recentImpact && chaseAgeSec >= heat.hitAfterSec[i])) return i + 2;
  }
  return playerSpeedMs >= heat.fastMs ? 2 : 1;
}

/**
 * Dynamically assigns tactical pursuit roles to active chasing cops:
 * - Closest cop → `'primary'` (direct chase & PIT/ram lunge)
 * - Next 1–2 cops → `'flanker'` (lateral intercept / boxing maneuver)
 * - Remaining farther cops → `'blocker'` (roadblock / cutoff duty)
 */
export function assignPursuitRoles(candidates: readonly ChaseRoleCandidate[]): Map<number, PoliceRole> {
  const roles = new Map<number, PoliceRole>();
  if (candidates.length === 0) return roles;
  const sorted = [...candidates].sort((a, b) => a.dist - b.dist);
  roles.set(sorted[0].id, 'primary');
  for (let i = 1; i < sorted.length; i++) {
    if (i <= 2 && sorted[i].dist < 190) {
      roles.set(sorted[i].id, 'flanker');
    } else {
      roles.set(sorted[i].id, 'blocker');
    }
  }
  return roles;
}

/**
 * Computes a flanking intercept point ahead and slightly beside the player so
 * flanking cruisers box the player instead of trailing single-file.
 */
export function flankInterceptPoint(
  playerX: number,
  playerZ: number,
  playerVx: number,
  playerVz: number,
  sideSign: 1 | -1,
  heatLevel: number,
  flank: Readonly<PoliceTuning['chase']['flank']> = POLICE_TUNING.chase.flank,
): { x: number; z: number } {
  const spd = flatLength(playerVx, playerVz);
  const leadSec = atHeat(flank.leadSec, heatLevel);
  const lx = playerX + playerVx * leadSec;
  const lz = playerZ + playerVz * leadSec;
  if (spd < 4) {
    return { x: lx, z: lz };
  }
  const ux = playerVx / spd;
  const uz = playerVz / spd;
  const rx = -uz;
  const rz = ux;
  const lateral = atHeat(flank.sideM, heatLevel);
  return {
    x: lx + rx * lateral * sideSign,
    z: lz + rz * lateral * sideSign,
  };
}

/**
 * Picks a ground road node inside `[minR, maxR]` around the player that stays at
 * least `minSpacingM` from other patrolling/active cops so units spread evenly.
 */
export function pickSpacedPatrolNode(
  nodes: readonly CityRoadNode[],
  playerX: number,
  playerZ: number,
  minR: number,
  maxR: number,
  otherCops: ReadonlyArray<{ x: number; z: number }>,
  minSpacingM: number,
  seed: number,
): CityRoadNode | null {
  if (nodes.length === 0) return null;
  const minSpSq = minSpacingM * minSpacingM;
  const start = Math.abs(seed) % nodes.length;
  const step = Math.max(1, Math.floor(nodes.length / 36));
  let fallback: CityRoadNode | null = null;
  let bestSpaceSq = -1;

  for (let k = 0; k < Math.min(36, nodes.length); k++) {
    const cand = nodes[(start + k * step) % nodes.length];
    if (!cand || cand.neighbors.length === 0 || (cand.y ?? 0) >= 0.3) continue;
    const d = flatLength(cand.x - playerX, cand.z - playerZ);
    if (d < minR || d > maxR) continue;
    let nearestSq = Infinity;
    for (let j = 0; j < otherCops.length; j++) {
      const dx = cand.x - otherCops[j].x;
      const dz = cand.z - otherCops[j].z;
      const d2 = dx * dx + dz * dz;
      if (d2 < nearestSq) nearestSq = d2;
    }
    if (nearestSq >= minSpSq) return cand;
    if (nearestSq > bestSpaceSq) {
      bestSpaceSq = nearestSq;
      fallback = cand;
    }
  }
  return fallback;
}

/** What a cop close to the player is doing as part of the team. */
export type TeamMove = 'follow' | 'box' | 'squeeze' | 'rest' | 'lineUp' | 'turnIn' | 'reserve';

/** Where the player is and which way (unit vector) and how fast they go. */
export interface TeamFrame {
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  speedMs: number;
}

/** Nearer the player's own line than this, a cop coming from behind would hit their bumper. */
const PASS_SIDE_M = 2;
/** Middle to middle, two cars in line touch from about this near. */
const BUMPER_M = 6;
/** A cop steers for a point this many seconds of its own driving ahead, and never nearer than this: any closer and it brakes for the bend. */
const AIM_AHEAD_SEC = 1;
const AIM_AHEAD_MIN_M = 10;
/** Turning in, it swings round much quicker. */
const TURN_IN_AHEAD_SEC = 0.4;

/** A place in the player's frame: metres ahead of them, and to their right. */
export function inTeamFrame(f: Readonly<TeamFrame>, x: number, z: number): { alongM: number; rightM: number } {
  const dx = x - f.x;
  const dz = z - f.z;
  return { alongM: dx * f.dirX + dz * f.dirZ, rightM: -dx * f.dirZ + dz * f.dirX };
}

/** Where a cop making this move belongs, in the player's frame. */
export function teamPlace(move: TeamMove, side: -1 | 1, tuning: Readonly<Pick<PoliceTuning, 'team' | 'nudge'>> = POLICE_TUNING): { alongM: number; rightM: number } {
  const { team, nudge } = tuning;
  switch (move) {
    case 'follow':
      return { alongM: -team.followM, rightM: 0 };
    case 'box':
      return { alongM: team.aheadM, rightM: side * team.sideM };
    case 'squeeze':
      return { alongM: team.squeezeAheadM, rightM: side * team.squeezeSideM };
    case 'rest':
      return { alongM: -team.restBehindM, rightM: side * team.sideM };
    case 'reserve':
      return { alongM: -team.reserveM, rightM: 0 };
    case 'lineUp':
      return { alongM: -nudge.behindM, rightM: side * nudge.sideM };
    case 'turnIn':
      return { alongM: -nudge.behindM, rightM: 0 };
  }
}

/** The point a cop at (`x`, `z`) going `ownMs` steers for to make this move, and how fast it goes. */
export function teamAim(
  f: Readonly<TeamFrame>,
  x: number,
  z: number,
  ownMs: number,
  move: TeamMove,
  side: -1 | 1,
  tuning: Readonly<Pick<PoliceTuning, 'team' | 'nudge'>> = POLICE_TUNING,
): { x: number; z: number; speedMs: number } {
  const place = teamPlace(move, side, tuning);
  const at = inTeamFrame(f, x, z);
  let speedMs = f.speedMs + tuning.team.closePerSec * (place.alongM - at.alongM);
  if (move === 'turnIn') speedMs = f.speedMs + tuning.nudge.turnInMs;
  // Out to the side first, then forward.
  else if (at.alongM < 0 && at.alongM > -BUMPER_M - 2 && Math.abs(at.rightM) < PASS_SIDE_M) speedMs = Math.min(speedMs, f.speedMs - (at.alongM > -BUMPER_M ? 2 : 0));
  const ahead = at.alongM + Math.max(AIM_AHEAD_MIN_M, ownMs * (move === 'turnIn' ? TURN_IN_AHEAD_SEC : AIM_AHEAD_SEC));
  return {
    x: f.x + f.dirX * ahead - f.dirZ * place.rightM,
    z: f.z + f.dirZ * ahead + f.dirX * place.rightM,
    speedMs: Math.max(0, speedMs),
  };
}

/** A car put on a street, facing along it. `y` is the road's height. */
export interface PatrolPose {
  x: number;
  y: number;
  z: number;
  headingRad: number;
}

/** No more junctions than this are looked at closely in one go. */
const SPOTS_TRIED = 12;
/** A spot counts as ahead of the player within about 75 degrees of their way. */
const AHEAD_DOT = 0.25;

/**
 * A street junction between `minM` and `maxM` from the player, not ahead of
 * them, that `free` allows (out of sight, no car on it), facing the road that
 * leads their way. `seed` varies where the search starts, `aheadDot` how far
 * ahead is too far (the cosine of the angle).
 */
export function pickCatchUpSpot(
  nodes: readonly CityRoadNode[],
  player: Readonly<{ x: number; z: number }>,
  velocity: Readonly<{ x: number; z: number }>,
  minM: number,
  maxM: number,
  seed: number,
  free: (x: number, z: number) => boolean,
  aheadDot = AHEAD_DOT,
): PatrolPose | null {
  const speed = flatLength(velocity.x, velocity.z);
  let tried = 0;
  for (let k = 0; k < nodes.length && tried < SPOTS_TRIED; k++) {
    // A step that shares no factor with most lengths: neighbours in the list are neighbours in the city.
    const n = nodes[(seed * 97 + k * 31) % nodes.length];
    if ((n.y ?? 0) >= 0.3 || n.neighbors.length < 2) continue;
    const dx = n.x - player.x;
    const dz = n.z - player.z;
    const dist = flatLength(dx, dz);
    if (dist < minM || dist > maxM) continue;
    if (speed > 3 && (dx * velocity.x + dz * velocity.z) / (dist * speed) > aheadDot) continue;
    tried++;
    if (!free(n.x, n.z)) continue;
    let headingRad = 0;
    let best = -Infinity;
    for (const id of n.neighbors) {
      const to = nodes[id];
      if (!to) continue;
      const lx = to.x - n.x;
      const lz = to.z - n.z;
      const dot = -(lx * dx + lz * dz) / ((flatLength(lx, lz) || 1) * dist);
      if (dot > best) {
        best = dot;
        headingRad = Math.atan2(-lx, -lz);
      }
    }
    return { x: n.x, y: n.y ?? 0, z: n.z, headingRad };
  }
  return null;
}
