import type { CityRoadNode } from './cityBake';
import type { CrosswalkSpan } from './crosswalks';
import { distanceToEdge, edgesNear, type EdgeBand } from './roadNetwork';

/** A vehicle as a pedestrian sees it: where it is and how it's moving (m, m/s). */
export interface PedestrianHazard {
  x: number;
  z: number;
  vx: number;
  vz: number;
  /** Vehicle elevation (m). Elevated overpass traffic (> 2.8m above street level) is not a threat to street walkers. */
  y?: number;
}

/** Below this a vehicle is parked, queuing or creeping: walk round it, don't leap. */
const MIN_THREAT_SPEED = 2.2;
/** Only react to a vehicle that will reach its closest point within this many seconds. */
const LOOK_AHEAD_SEC = 1.4;
/** ...and whose path passes within this of the pedestrian. */
const MISS_DISTANCE_M = 3.2;
/** Never react to anything further away than this, however fast. */
const MAX_REACT_DIST_M = 14;
/** Max vertical gap between a ground walker (y≈0.8) and a threatening vehicle (ignores overpass traffic). */
const MAX_THREAT_DY_M = 2.8;

/**
 * Should a pedestrian at (px, pz) dive out of the way of `h`? Only when the
 * vehicle is moving, heading toward them, and will pass close soon. A stopped
 * car at a red light, one on an overpass, or one driving away or along a parallel lane, is no threat.
 */
export function isDiveThreat(px: number, pz: number, h: Readonly<PedestrianHazard>): boolean {
  if (h.y !== undefined && Math.abs(h.y - 0.8) > MAX_THREAT_DY_M) return false;
  const dx = px - h.x;
  const dz = pz - h.z;
  const dist = Math.hypot(dx, dz);
  if (dist > MAX_REACT_DIST_M) return false;
  const speed = Math.hypot(h.vx, h.vz);
  if (speed < MIN_THREAT_SPEED) return false;
  // Time until the vehicle is closest to the pedestrian; negative means it's moving away.
  const tClosest = (dx * h.vx + dz * h.vz) / (speed * speed);
  if (tClosest <= 0 || tClosest > LOOK_AHEAD_SEC) return dist < 1.5 && tClosest > -0.2;
  const missX = dx - h.vx * tClosest;
  const missZ = dz - h.vz * tClosest;
  return Math.hypot(missX, missZ) < MISS_DISTANCE_M;
}

const HOP_LOOK_AHEAD_SEC = 2.2;
const HOP_MISS_DISTANCE_M = 5.2;
const MAX_HOP_REACT_DIST_M = 20;

/** Tier 1 alertness: vehicle approaching nearby triggers a startled hop before dive range. */
export function isHopThreat(px: number, pz: number, h: Readonly<PedestrianHazard>): boolean {
  if (h.y !== undefined && Math.abs(h.y - 0.8) > MAX_THREAT_DY_M) return false;
  const dx = px - h.x;
  const dz = pz - h.z;
  const dist = Math.hypot(dx, dz);
  if (dist > MAX_HOP_REACT_DIST_M) return false;
  const speed = Math.hypot(h.vx, h.vz);
  if (speed < MIN_THREAT_SPEED) return false;
  const tClosest = (dx * h.vx + dz * h.vz) / (speed * speed);
  if (tClosest <= 0 || tClosest > HOP_LOOK_AHEAD_SEC) return false;
  const missX = dx - h.vx * tClosest;
  const missZ = dz - h.vz * tClosest;
  return Math.hypot(missX, missZ) < HOP_MISS_DISTANCE_M;
}

export interface SidewalkSegment {
  key: number;
  ax: number;
  az: number;
  bx: number;
  bz: number;
  /** Non-null when this segment is a signalized crosswalk. */
  crossing: { node: CityRoadNode; span: CrosswalkSpan } | null;
}

interface EndpointRef {
  segIndex: number;
  atB: boolean;
}

export interface SidewalkNetwork {
  readonly segments: readonly SidewalkSegment[];
  readonly buckets: ReadonlyMap<number, readonly EndpointRef[]>;
  readonly cellSize: number;
  /** True where a car drives at street level: only a crosswalk may lead over it. */
  readonly onRoad: (x: number, z: number) => boolean;
}

const BUCKET_CELL_M = 24;
const CORNER_CONNECT_M = 14;
const MIN_SIDEWALK_SEG_M = 5;
/** How far apart a strip or a link between two strips is tested for roads. */
const ROAD_TEST_STEP_M = 1;
/** Walkers keep this far out of the carriageway. */
const ROAD_CLEAR_M = 0.4;

function bucketKey(cx: number, cz: number): number {
  return ((cx + 4096) << 13) ^ (cz + 4096);
}

/** True when (x, z) lies inside any ground road carriageway (`margin` metres wider, 0.5 at most). */
export function isPointOnGroundRoad(
  nodes: readonly CityRoadNode[],
  groundEdges: readonly EdgeBand[],
  x: number,
  z: number,
  margin = 0.25,
): boolean {
  for (const e of edgesNear(nodes, groundEdges, x, z)) if (distanceToEdge(nodes, e, x, z) < e.halfWidth + margin) return true;
  return false;
}

/** May someone walk straight from one point to the other without stepping onto a road? */
export function isWalkClear(net: Pick<SidewalkNetwork, 'onRoad'>, ax: number, az: number, bx: number, bz: number): boolean {
  const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / ROAD_TEST_STEP_M));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (net.onRoad(ax + (bx - ax) * t, az + (bz - az) * t)) return false;
  }
  return true;
}

/**
 * Builds a spatial network of sidewalk strips (both sides of ground non-freeway
 * path streets) and signalized crosswalks so walkers traverse blocks and wait
 * at curbs for walk signals instead of pacing a single strip forever.
 *
 * A strip is cut wherever another road (`groundEdges`) runs over it or
 * `isBlocked` (a building, water) stands on it, so nobody walks along it into
 * traffic. Crosswalks whose curbs are themselves in a road are left out.
 */
export function buildSidewalkNetwork(
  nodes: readonly CityRoadNode[],
  sidewalkEdges: readonly EdgeBand[],
  crosswalks: readonly { node: CityRoadNode; span: CrosswalkSpan }[],
  groundEdges: readonly EdgeBand[] = [],
  isBlocked: (x: number, z: number) => boolean = () => false,
): SidewalkNetwork {
  const segments: SidewalkSegment[] = [];
  const buckets = new Map<number, EndpointRef[]>();
  const onRoad = (x: number, z: number): boolean => isPointOnGroundRoad(nodes, groundEdges, x, z, ROAD_CLEAR_M);

  const addBucket = (x: number, z: number, ref: EndpointRef) => {
    const k = bucketKey(Math.floor(x / BUCKET_CELL_M), Math.floor(z / BUCKET_CELL_M));
    let list = buckets.get(k);
    if (!list) {
      list = [];
      buckets.set(k, list);
    }
    list.push(ref);
  };

  const pushSeg = (ax: number, az: number, bx: number, bz: number, crossing: SidewalkSegment['crossing']): void => {
    const segIndex = segments.length;
    segments.push({ key: segIndex, ax, az, bx, bz, crossing });
    addBucket(ax, az, { segIndex, atB: false });
    addBucket(bx, bz, { segIndex, atB: true });
  };

  /** Adds the clear stretches of the line from a to b. */
  const layStrip = (ax: number, az: number, bx: number, bz: number): void => {
    const len = Math.hypot(bx - ax, bz - az);
    const steps = Math.ceil(len / ROAD_TEST_STEP_M);
    let from = -1;
    for (let i = 0; i <= steps + 1; i++) {
      const t = i / steps;
      const x = ax + (bx - ax) * t;
      const z = az + (bz - az) * t;
      if (i <= steps && !onRoad(x, z) && !isBlocked(x, z)) {
        if (from < 0) from = t;
        continue;
      }
      if (from >= 0) {
        const to = (i - 1) / steps;
        if ((to - from) * len >= MIN_SIDEWALK_SEG_M) {
          pushSeg(ax + (bx - ax) * from, az + (bz - az) * from, ax + (bx - ax) * to, az + (bz - az) * to, null);
        }
        from = -1;
      }
    }
  };

  for (let i = 0; i < sidewalkEdges.length; i++) {
    const e = sidewalkEdges[i];
    const na = nodes[e.a];
    const nb = nodes[e.b];
    if (!na || !nb) continue;
    if ((na.y ?? 0) > 0.3 || (nb.y ?? 0) > 0.3) continue;
    const dx = nb.x - na.x;
    const dz = nb.z - na.z;
    const len = Math.hypot(dx, dz);
    if (len < MIN_SIDEWALK_SEG_M) continue;
    const offset = Math.max(2, e.halfWidth - 1.5);
    const nx = (-dz / len) * offset;
    const nz = (dx / len) * offset;
    layStrip(na.x + nx, na.z + nz, nb.x + nx, nb.z + nz);
    layStrip(na.x - nx, na.z - nz, nb.x - nx, nb.z - nz);
  }

  for (let i = 0; i < crosswalks.length; i++) {
    const cw = crosswalks[i];
    const { a, b } = cw.span;
    if ((cw.node.y ?? 0) > 0.3 || onRoad(a.x, a.z) || onRoad(b.x, b.z)) continue;
    pushSeg(a.x, a.z, b.x, b.z, cw);
  }

  return { segments, buckets, cellSize: BUCKET_CELL_M, onRoad };
}

export interface NextSidewalkChoice {
  segKey: number;
  ax: number;
  az: number;
  bx: number;
  bz: number;
  crossing: SidewalkSegment['crossing'];
}

/**
 * Picks a connected sidewalk leg or crosswalk starting near (x, z), avoiding
 * immediate reversal down `lastSegKey` whenever another corner connection exists.
 */
export function pickNextSidewalkSegment(
  net: SidewalkNetwork,
  x: number,
  z: number,
  lastSegKey: number,
  seed: number,
  isBlocked?: (px: number, pz: number) => boolean,
): NextSidewalkChoice | null {
  if (net.segments.length === 0) return null;
  const cx = Math.floor(x / net.cellSize);
  const cz = Math.floor(z / net.cellSize);
  const candidates: Array<{ choice: NextSidewalkChoice; distSq: number }> = [];
  const maxDistSq = CORNER_CONNECT_M * CORNER_CONNECT_M;

  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      const list = net.buckets.get(bucketKey(cx + ox, cz + oz));
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const ref = list[i];
        const seg = net.segments[ref.segIndex];
        if (seg.key === lastSegKey) continue;
        const sx = ref.atB ? seg.bx : seg.ax;
        const sz = ref.atB ? seg.bz : seg.az;
        const ex = ref.atB ? seg.ax : seg.bx;
        const ez = ref.atB ? seg.az : seg.bz;
        const dSq = (sx - x) * (sx - x) + (sz - z) * (sz - z);
        if (dSq > maxDistSq) continue;
        if (isBlocked && (isBlocked(sx, sz) || isBlocked(ex, ez))) continue;
        if (!isWalkClear(net, x, z, sx, sz)) continue;
        candidates.push({
          choice: { segKey: seg.key, ax: sx, az: sz, bx: ex, bz: ez, crossing: seg.crossing },
          distSq: dSq,
        });
      }
    }
  }

  if (candidates.length === 0) return null;
  // Prefer corners closely attached to the current curb (within 6.5m) if any exist.
  const close = candidates.filter((c) => c.distSq <= 6.5 * 6.5);
  const pool = close.length > 0 ? close : candidates;
  const idx = Math.abs(seed) % pool.length;
  return pool[idx].choice;
}

/**
 * Plans a multi-leg connected sidewalk & crosswalk errand using bounded A*
 * over the `SidewalkNetwork`, starting near `(startX, startZ)` and heading
 * toward a reachable destination segment selected by `seed` (80–260 m away).
 * Returns an ordered list of legs (empty if unreachable within expansion budget).
 */
export function planSidewalkErrand(
  net: SidewalkNetwork,
  startX: number,
  startZ: number,
  lastSegKey: number,
  seed: number,
  isBlocked?: (px: number, pz: number) => boolean,
  maxExpansions = 96,
): NextSidewalkChoice[] {
  const segCount = net.segments.length;
  if (segCount === 0) return [];

  // Pick a reasonable errand goal segment 60..260 m away.
  let goalSeg = -1;
  const startIdx = Math.abs(seed) % segCount;
  const step = Math.max(1, Math.floor(segCount / 24));
  for (let k = 0; k < Math.min(24, segCount); k++) {
    const s = net.segments[(startIdx + k * step) % segCount];
    if (s.key === lastSegKey) continue;
    const mx = (s.ax + s.bx) * 0.5;
    const mz = (s.az + s.bz) * 0.5;
    const d = Math.hypot(mx - startX, mz - startZ);
    if (d >= 60 && d <= 260) {
      goalSeg = s.key;
      break;
    }
  }
  if (goalSeg < 0) return [];
  const goal = net.segments[goalSeg];
  const gx = (goal.ax + goal.bx) * 0.5;
  const gz = (goal.az + goal.bz) * 0.5;

  const first = pickNextSidewalkSegment(net, startX, startZ, lastSegKey, seed, isBlocked);
  if (!first) return [];

  interface AStarNode {
    choice: NextSidewalkChoice;
    g: number;
    f: number;
    parent: number;
  }

  const nodes: AStarNode[] = [{ choice: first, g: 0, f: Math.hypot(first.bx - gx, first.bz - gz), parent: -1 }];
  const open: number[] = [0];
  const visited = new Set<number>([first.segKey]);
  const maxDistSq = CORNER_CONNECT_M * CORNER_CONNECT_M;

  let bestIdx = 0;
  let bestH = Math.hypot(first.bx - gx, first.bz - gz);
  let expansions = 0;

  while (open.length > 0 && expansions < maxExpansions) {
    expansions++;
    // Pop lowest f-score node.
    let openPos = 0;
    for (let i = 1; i < open.length; i++) {
      if (nodes[open[i]].f < nodes[open[openPos]].f) openPos = i;
    }
    const curIdx = open.splice(openPos, 1)[0];
    const cur = nodes[curIdx];
    const curH = Math.hypot(cur.choice.bx - gx, cur.choice.bz - gz);
    if (curH < bestH) {
      bestH = curH;
      bestIdx = curIdx;
    }
    if (cur.choice.segKey === goalSeg || curH < 18) {
      bestIdx = curIdx;
      break;
    }

    const cx = Math.floor(cur.choice.bx / net.cellSize);
    const cz = Math.floor(cur.choice.bz / net.cellSize);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const list = net.buckets.get(bucketKey(cx + ox, cz + oz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const ref = list[i];
          const seg = net.segments[ref.segIndex];
          if (visited.has(seg.key)) continue;
          const sx = ref.atB ? seg.bx : seg.ax;
          const sz = ref.atB ? seg.bz : seg.az;
          const ex = ref.atB ? seg.ax : seg.bx;
          const ez = ref.atB ? seg.az : seg.bz;
          const dSq = (sx - cur.choice.bx) * (sx - cur.choice.bx) + (sz - cur.choice.bz) * (sz - cur.choice.bz);
          if (dSq > maxDistSq) continue;
          if (isBlocked && (isBlocked(sx, sz) || isBlocked(ex, ez))) continue;
          if (!isWalkClear(net, cur.choice.bx, cur.choice.bz, sx, sz)) continue;
          visited.add(seg.key);
          const legLen = Math.hypot(ex - sx, ez - sz);
          // Slightly prefer sidewalks over crossing streets when cost is comparable.
          const g = cur.g + legLen + (seg.crossing ? 6 : 0);
          const h = Math.hypot(ex - gx, ez - gz);
          const newIdx = nodes.length;
          nodes.push({
            choice: { segKey: seg.key, ax: sx, az: sz, bx: ex, bz: ez, crossing: seg.crossing },
            g,
            f: g + h,
            parent: curIdx,
          });
          open.push(newIdx);
        }
      }
    }
  }

  // Reconstruct path (limit to 8 legs so errands refresh naturally).
  const path: NextSidewalkChoice[] = [];
  let trace = bestIdx;
  while (trace >= 0) {
    path.push(nodes[trace].choice);
    trace = nodes[trace].parent;
  }
  path.reverse();
  return path.slice(0, 8);
}

/**
 * Computes a clean staggered waiting spot along a crosswalk curb so multiple
 * pedestrians queued at a red signal line up neatly instead of overlapping.
 */
export function crosswalkQueueOffset(
  span: CrosswalkSpan,
  atEndB: boolean,
  queueSlot: number,
): { ox: number; oz: number } {
  if (queueSlot <= 0) return { ox: 0, oz: 0 };
  const dx = span.b.x - span.a.x;
  const dz = span.b.z - span.a.z;
  const len = Math.hypot(dx, dz) || 1;
  // Direction pointing back onto the sidewalk away from the curb.
  const backSign = atEndB ? 1 : -1;
  const bx = (dx / len) * backSign;
  const bz = (dz / len) * backSign;
  const tx = -bz;
  const tz = bx;
  const row = Math.floor(queueSlot / 2);
  const col = queueSlot % 2 === 0 ? -0.45 : 0.45;
  const backDist = Math.min(2.4, 0.7 * row);
  return {
    ox: tx * col + bx * backDist,
    oz: tz * col + bz * backDist,
  };
}

/**
 * Dynamic pedestrian steering offset around stopped/yielded ground vehicles
 * and nearby street props. Strictly ignores elevated vehicles (> 2.8 m above ground).
 */
export function computePedestrianAvoidance(
  px: number,
  pz: number,
  hazards: ReadonlyArray<Readonly<PedestrianHazard>>,
  hazardCount: number,
  props?: ReadonlyArray<{ position: { x: number; y: number; z: number }; radius?: number }>,
): { sx: number; sz: number } {
  let sx = 0;
  let sz = 0;

  for (let i = 0; i < hazardCount; i++) {
    const h = hazards[i];
    const radius = 3.8;
    const dx = px - h.x;
    const dz = pz - h.z;
    // Nearly every vehicle is streets away: this check runs for each of them and each walker.
    if (dx > radius || dx < -radius || dz > radius || dz < -radius) continue;
    if (h.y !== undefined && Math.abs(h.y - 0.8) > MAX_THREAT_DY_M) continue;
    const speed = Math.hypot(h.vx, h.vz);
    // Only steer smoothly around stopped/slow cars (fast cars trigger dive/hop instead).
    if (speed > 3.8) continue;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.05 && dist < radius) {
      const push = (1 - dist / radius) * 2.2;
      sx += (dx / dist) * push;
      sz += (dz / dist) * push;
    }
  }

  if (props) {
    for (let i = 0; i < props.length; i++) {
      const pr = props[i];
      if (Math.abs(pr.position.y - 0.5) > 2.5) continue;
      const dx = px - pr.position.x;
      const dz = pz - pr.position.z;
      const dist = Math.hypot(dx, dz);
      const radius = (pr.radius ?? 0.7) + 1.1;
      if (dist > 0.05 && dist < radius) {
        const push = (1 - dist / radius) * 1.4;
        sx += (dx / dist) * push;
        sz += (dz / dist) * push;
      }
    }
  }

  const mag = Math.hypot(sx, sz);
  if (mag > 2.0) {
    sx = (sx / mag) * 2.0;
    sz = (sz / mag) * 2.0;
  }
  return { sx, sz };
}
