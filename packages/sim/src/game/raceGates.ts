import type { MissionKind } from '@metro/content';
import type { CityRoadGraph } from './cityBake';
import { firstGates, OpenOrder } from './openOrder';
import { edgesNear } from './roadNetwork';
import { planRoadRoute } from './roadRoute';

/*
 * Race gates: the one set of rules for passing checkpoints, counting laps and
 * telling who is ahead. The player's mission, the AI rivals and the server's
 * online referee all use it, so they cannot disagree.
 *
 * A `RaceCourse` is the fixed part (where the gates are and the road between
 * them), a `GateProgress` one racer's way through it. Pure: no clock, no
 * world; callers pass where a racer was and is, and when.
 */

/** Which way a gate may be passed: the road's way only, or any way. */
export interface GateRules {
  /** The way through, as a heading; worked out from the road when left out. */
  yawRad?: number;
  /** Full width across the road; the road's own when left out. */
  widthM?: number;
  /** Counts whichever way it is passed; when left out, only a circuit's gates mind. */
  anyWay?: boolean;
}

export interface RaceGate {
  x: number;
  z: number;
  /** A car counts as at the gate this near its line. */
  radius: number;
  /** Unit direction of travel through it. */
  nx: number;
  nz: number;
  /** The gate's line reaches this far either side of its centre (0: a circle). */
  reachM: number;
  /** Counts only for a car moving the way of (nx, nz). */
  directional: boolean;
}

interface Leg {
  points: ReadonlyArray<{ x: number; z: number }>;
  /** Distance along the leg at each point. */
  at: readonly number[];
  lengthM: number;
}

export interface RaceCourse {
  gates: readonly RaceGate[];
  laps: number;
  /** The road to each gate from the one before (the first from the start). */
  legs: readonly Leg[];
  /** With laps, the road from the last gate back to the first. */
  wrap: Leg | null;
  /** Some gate minds which way it is passed, so the racer is told when going the wrong way. */
  directional: boolean;
  /** Its gates may be passed in any order, the last one last; null where they follow each other. */
  open: OpenOrder | null;
}

export interface GateProgress {
  /** The gate to pass next, which is how many of this lap's are passed; the gate count once finished. */
  checkpointIndex: number;
  /** Which gates are passed, bit i for gate i; kept only where they may be passed in any order. */
  taken: number;
  /** From 1. */
  lap: number;
  finished: boolean;
  /** When the last gate was passed, on the caller's clock. */
  lastGateTime: number;
  /** Went into the next gate the wrong way: it counts again once driven the right way, or left. */
  blocked: boolean;
  /** The next gate is the one just passed (a lap with one gate): it must be left first. */
  mustLeave: boolean;
  wrongWay: boolean;
  /** Metres driven against the course without a break. */
  backM: number;
}

export interface CourseMission {
  kind: MissionKind;
  laps?: number;
  /** The checkpoints before the last may be taken in any order. */
  anyOrder?: boolean;
  spawn: { x: number; z: number; yawRad: number };
  checkpoints: ReadonlyArray<{ x: number; z: number; radius: number; gate?: GateRules }>;
  /** The roads to each gate where they are known already, from the start on; with laps, one more from the last gate to the first. Left out, the shortest ones. */
  roads?: ReadonlyArray<ReadonlyArray<{ x: number; z: number }>>;
}

/** A gate counts when the car's way is at most about 84 degrees off its own. */
const MIN_FORWARD_DOT = 0.1;
/** Movement smaller than this has no direction to judge. */
const STILL_M = 1e-3;
/** The road and this much of each sidewalk are inside a gate. */
const SIDEWALK_M = 2;
/** How far down the road from the start to look for the way the race goes. */
const START_LOOK_M = 150;
/** Going the wrong way: against the course by this much, for this far, this near its road. */
const WRONG_WAY_DOT = -0.5;
const WRONG_WAY_M = 15;
const COURSE_NEAR_M = 20;

export function newGateProgress(): GateProgress {
  return { checkpointIndex: 0, taken: 0, lap: 1, finished: false, lastGateTime: 0, blocked: false, mustLeave: false, wrongWay: false, backM: 0 };
}

export function resetGateProgress(p: GateProgress): void {
  p.checkpointIndex = 0;
  p.taken = 0;
  p.lap = 1;
  p.finished = false;
  p.lastGateTime = 0;
  forgetApproach(p);
}

/** After a jump (reset, rewind, restore): how the racer came to the next gate no longer holds. */
export function forgetApproach(p: GateProgress): void {
  p.blocked = false;
  p.mustLeave = false;
  p.wrongWay = false;
  p.backM = 0;
}

/** Gates passed since the start, over all laps. */
export function gatesPassed(course: RaceCourse, p: Readonly<Pick<GateProgress, 'lap' | 'checkpointIndex'>>): number {
  return (p.lap - 1) * course.gates.length + p.checkpointIndex;
}

// --- Building a course -------------------------------------------------------

const courses = new WeakMap<CityRoadGraph, WeakMap<object, RaceCourse>>();

/**
 * A mission's gates and the roads between them. Each gate faces halfway
 * between the road in and the road out and is as wide as its road, unless the
 * level says otherwise. Without a road graph the legs are straight lines.
 */
export function raceCourse(mission: CourseMission, graph?: CityRoadGraph | null): RaceCourse {
  if (!graph) return buildCourse(mission, null);
  let byMission = courses.get(graph);
  if (!byMission) courses.set(graph, (byMission = new WeakMap()));
  let course = byMission.get(mission);
  if (!course) byMission.set(mission, (course = buildCourse(mission, graph)));
  return course;
}

function buildCourse(mission: CourseMission, graph: CityRoadGraph | null): RaceCourse {
  const stops = mission.checkpoints;
  const laps = Math.max(1, mission.laps ?? 1);
  const given = mission.roads?.map(measure);
  const legs = given?.slice(0, stops.length) ?? stops.map((s, i) => (i === 0 ? firstLeg(graph, mission.spawn, s) : buildLeg(graph, stops[i - 1], s)));
  const wrap = laps > 1 && stops.length > 0 ? given?.[stops.length] ?? buildLeg(graph, stops[stops.length - 1], stops[0]) : null;

  const gates = stops.map((s, i): RaceGate => {
    const rules = s.gate ?? {};
    const ways = [wayIn(legs[i], s.radius)];
    if (i === 0 && wrap) ways.push(wayIn(wrap, s.radius));
    const after = legs[i + 1] ?? wrap;
    const n = rules.yawRad !== undefined ? { x: -Math.sin(rules.yawRad), z: -Math.cos(rules.yawRad) } : facing(ways, after ? wayOut(after, s.radius) : null);
    const half = rules.widthM !== undefined ? rules.widthM / 2 : roadHalfWidth(graph, s.x, s.z);
    const strict = rules.anyWay === undefined ? mission.kind === 'circuit' : !rules.anyWay;
    // A road that comes in against its own gate (a hairpin at the junction) could never pass it.
    const passable = rules.yawRad !== undefined || ways.every((w) => w.x * n.x + w.z * n.z > MIN_FORWARD_DOT * 2);
    return { x: s.x, z: s.z, radius: s.radius, nx: n.x, nz: n.z, reachM: Math.max(0, half - s.radius), directional: strict && passable };
  });
  const open = mission.anyOrder && laps === 1 && gates.length > 1 ? new OpenOrder(graph, gates, legs[0].lengthM) : null;
  return { gates, laps, legs, wrap, directional: gates.some((g) => g.directional), open };
}

interface Way {
  x: number;
  z: number;
}

function buildLeg(graph: CityRoadGraph | null, from: Way, to: Way): Leg {
  const route = graph && graph.nodes.length > 0 ? planRoadRoute(graph, from.x, from.z, to.x, to.z) : [];
  const points: Way[] = [{ x: from.x, z: from.z }];
  for (const p of [...route, to]) {
    const last = points[points.length - 1];
    if (Math.hypot(p.x - last.x, p.z - last.z) > 0.5) points.push({ x: p.x, z: p.z });
  }
  return measure(points);
}

function measure(points: readonly Way[]): Leg {
  const at = [0];
  for (let i = 1; i < points.length; i++) at.push(at[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z));
  return { points, at, lengthM: at[at.length - 1] };
}

/**
 * The road from the start. A route begins at the nearest junction, which may
 * be behind the grid; the race goes the way the cars face, so look further on
 * until it does too.
 */
function firstLeg(graph: CityRoadGraph | null, spawn: CourseMission['spawn'], to: Way): Leg {
  const fx = -Math.sin(spawn.yawRad);
  const fz = -Math.cos(spawn.yawRad);
  const plain = buildLeg(graph, spawn, to);
  for (let ahead = 0; ahead <= START_LOOK_M; ahead += 15) {
    const leg = ahead === 0 ? plain : buildLeg(graph, { x: spawn.x + fx * ahead, z: spawn.z + fz * ahead }, to);
    const [a, b] = leg.points;
    if (!b || (b.x - a.x) * fx + (b.z - a.z) * fz <= 0) continue;
    return ahead === 0 ? leg : measure([{ x: spawn.x, z: spawn.z }, ...leg.points]);
  }
  return plain;
}

/** The point `m` metres along a leg. */
function pointAt(leg: Leg, m: number): Way {
  for (let i = 1; i < leg.points.length; i++) {
    if (leg.at[i] < m) continue;
    const a = leg.points[i - 1];
    const b = leg.points[i];
    const t = (m - leg.at[i - 1]) / (leg.at[i] - leg.at[i - 1]);
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  }
  return leg.points[leg.points.length - 1];
}

function unit(a: Way, b: Way): Way {
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  return len > 1e-6 ? { x: (b.x - a.x) / len, z: (b.z - a.z) / len } : { x: 0, z: 0 };
}

const wayIn = (leg: Leg, radius: number): Way => unit(pointAt(leg, Math.max(0, leg.lengthM - radius)), leg.points[leg.points.length - 1]);
const wayOut = (leg: Leg, radius: number): Way => unit(leg.points[0], pointAt(leg, Math.min(leg.lengthM, radius)));

/** Halfway between coming in and going out; the way in when the road turns right back. */
function facing(ins: readonly Way[], out: Way | null): Way {
  const sum = { x: out?.x ?? 0, z: out?.z ?? 0 };
  for (const w of ins) {
    sum.x += w.x / ins.length;
    sum.z += w.z / ins.length;
  }
  return Math.hypot(sum.x, sum.z) > 0.3 ? unit({ x: 0, z: 0 }, sum) : ins[0];
}

function roadHalfWidth(graph: CityRoadGraph | null, x: number, z: number): number {
  if (!graph?.edges) return 0;
  let half = 0;
  for (const e of edgesNear(graph.nodes, graph.edges, x, z)) half = Math.max(half, e.halfWidth + SIDEWALK_M);
  return half;
}

// --- Passing gates -----------------------------------------------------------

function distanceToGate(g: Readonly<RaceGate>, x: number, z: number): number {
  const dx = x - g.x;
  const dz = z - g.z;
  if (g.reachM === 0) return Math.hypot(dx, dz);
  // Along the gate's line, which runs across the road.
  const side = Math.max(-g.reachM, Math.min(g.reachM, dx * -g.nz + dz * g.nx));
  return Math.hypot(dx + g.nz * side, dz - g.nx * side);
}

/** How far along a-b (0..1) a car first is at the gate; -1 when it never is. */
function entry(g: Readonly<RaceGate>, r: number, ax: number, az: number, bx: number, bz: number): number {
  const from = distanceToGate(g, ax, az);
  if (from <= r) return 0;
  if (from > r + Math.hypot(bx - ax, bz - az)) return -1;
  const d = (t: number) => distanceToGate(g, ax + (bx - ax) * t, az + (bz - az) * t);
  // The distance falls, then rises: find its lowest point, then where it first got to r before that.
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (d(m1) <= d(m2)) hi = m2;
    else lo = m1;
  }
  if (d(hi) > r) return -1;
  lo = 0;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (d(mid) <= r) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** Of the gates that count now, the one a-b comes to first; -1 when it meets none. */
function firstMet(course: RaceCourse, order: OpenOrder, taken: number, slack: number, ax: number, az: number, bx: number, bz: number): number {
  let first = -1;
  let least = Infinity;
  course.gates.forEach((g, i) => {
    const t = order.isOpen(taken, i) ? entry(g, g.radius + slack, ax, az, bx, bz) : -1;
    if (t < 0 || t >= least) return;
    first = i;
    least = t;
  });
  return first;
}

export interface AdvanceOptions {
  /** Extra metres round each gate (the rivals', who aim a little wide of it). */
  slackM?: number;
  /** Ignore which way gates are passed. */
  anyWay?: boolean;
  /** Keep to the order they are listed in, also where any would do (the rivals, who drive one line). */
  inOrder?: boolean;
  /** Called for each gate passed, in order. */
  onPass?: (gate: number, lap: number, time: number) => void;
}

/**
 * Moves a racer from (ax, az) at `t0` to (bx, bz) at `t1` and passes every
 * gate met on the way, in order (or, on an open course, as they come): a fast
 * car or a slow connection may meet several in one go. Gates count from anywhere inside them, so a car already
 * there when its turn comes need not leave and come back. For a jump, pass
 * the same point twice. Returns how many were passed.
 */
export function advanceGates(
  course: RaceCourse,
  p: GateProgress,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  t0: number,
  t1: number,
  options: AdvanceOptions = {},
): number {
  const slack = options.slackM ?? 0;
  const moved = Math.hypot(bx - ax, bz - az);
  let passed = 0;
  while (!p.finished) {
    const gate = course.open && !options.inOrder ? firstMet(course, course.open, p.taken, slack, ax, az, bx, bz) : p.checkpointIndex;
    const g = course.gates[gate];
    if (!g) break;
    const r = g.radius + slack;
    const endsOutside = distanceToGate(g, bx, bz) > r;
    if (p.mustLeave) {
      if (endsOutside) p.mustLeave = false;
      break;
    }
    const t = entry(g, r, ax, az, bx, bz);
    if (t < 0) {
      p.blocked = false;
      break;
    }
    if (g.directional && !options.anyWay) {
      const forward = moved > STILL_M ? ((bx - ax) * g.nx + (bz - az) * g.nz) / moved : null;
      if (forward === null ? p.blocked : forward <= MIN_FORWARD_DOT) {
        p.blocked = !endsOutside;
        if (forward !== null && forward < -MIN_FORWARD_DOT) p.wrongWay = true;
        break;
      }
    }
    const time = t0 + (t1 - t0) * t;
    ax += (bx - ax) * t;
    az += (bz - az) * t;
    t0 = time;
    p.lastGateTime = time;
    forgetApproach(p);
    const lap = p.lap;
    if (course.open) p.taken |= 1 << gate;
    p.checkpointIndex++;
    if (p.checkpointIndex >= course.gates.length) {
      if (p.lap < course.laps) {
        p.lap++;
        p.checkpointIndex = 0;
        p.mustLeave = course.gates.length === 1;
      } else {
        p.finished = true;
      }
    }
    passed++;
    options.onPass?.(gate, lap, time);
  }
  return passed;
}

// --- Along the course --------------------------------------------------------

const projection = { m: 0, dist: 0, tx: 0, tz: 0 };

/** The nearest point of a leg. Behind the start of the very first leg counts as less than nothing. */
function project(leg: Leg, x: number, z: number, openStart: boolean): typeof projection {
  const out = projection;
  out.m = 0;
  out.dist = Infinity;
  out.tx = 0;
  out.tz = 0;
  for (let i = 1; i < leg.points.length; i++) {
    const a = leg.points[i - 1];
    const b = leg.points[i];
    const len = leg.at[i] - leg.at[i - 1];
    const tx = (b.x - a.x) / len;
    const tz = (b.z - a.z) / len;
    let m = Math.min(len, (x - a.x) * tx + (z - a.z) * tz);
    if (m < 0 && !(openStart && i === 1)) m = 0;
    const dist = Math.hypot(a.x + tx * m - x, a.z + tz * m - z);
    if (dist < out.dist) {
      out.m = leg.at[i - 1] + m;
      out.dist = dist;
      out.tx = tx;
      out.tz = tz;
    }
  }
  return out;
}

const legTo = (course: RaceCourse, p: Readonly<Pick<GateProgress, 'lap' | 'checkpointIndex'>>): Leg | undefined =>
  p.checkpointIndex === 0 && p.lap > 1 && course.wrap ? course.wrap : course.legs[p.checkpointIndex];

/**
 * Metres of course a racer has done: the legs behind them plus how far along
 * the present one they are. It never falls or leaps at a lap's end, so
 * standings by it hold still there. Cars on the grid behind the start have
 * done less than nothing. On an open course it is what the shortest way
 * through the gates they have left saves; `y` tells which road of two over
 * each other they are on.
 */
export function courseDistance(course: RaceCourse, p: Readonly<Pick<GateProgress, 'lap' | 'checkpointIndex'> & { taken?: number }>, x: number, z: number, y?: number): number {
  if (course.open) {
    const taken = p.taken ?? firstGates(p.checkpointIndex);
    if (taken === 0) {
      // Nowhere counts as on the start. A grid may face away from the first gate: turning round there is no way to count on.
      const from = Number.isFinite(x) ? project(course.legs[0], x, z, true) : null;
      if (!from || from.dist < COURSE_NEAR_M) return from?.m ?? 0;
    }
    return course.open.lengthM - course.open.remaining(taken, x, z, y);
  }
  let done = 0;
  for (let lap = 1; lap <= p.lap; lap++) {
    const upTo = lap < p.lap ? course.legs.length : p.checkpointIndex;
    for (let i = 0; i < upTo; i++) done += (i === 0 && lap > 1 && course.wrap ? course.wrap : course.legs[i]).lengthM;
  }
  const leg = legTo(course, p);
  if (!leg || leg.points.length < 2) return done;
  return done + project(leg, x, z, p.lap === 1 && p.checkpointIndex === 0).m;
}

/** How long the whole race is. */
export function courseLength(course: RaceCourse): number {
  if (course.open) return course.open.lengthM;
  const sum = (legs: readonly Leg[]): number => legs.reduce((m, leg) => m + leg.lengthM, 0);
  return sum(course.legs) + (course.wrap ? (course.laps - 1) * (course.wrap.lengthM + sum(course.legs.slice(1))) : 0);
}

/** Tells a racer on a course with one-way gates when they drive it backwards. */
export function watchWrongWay(course: RaceCourse, p: GateProgress, ax: number, az: number, bx: number, bz: number): void {
  if (!course.directional || p.finished) return;
  const moved = Math.hypot(bx - ax, bz - az);
  const leg = legTo(course, p);
  // Under about 2 m/s is manoeuvring.
  if (!leg || moved < 0.035) return;
  const at = project(leg, bx, bz, false);
  if (at.dist > COURSE_NEAR_M) return;
  const along = ((bx - ax) * at.tx + (bz - az) * at.tz) / moved;
  if (along < WRONG_WAY_DOT) {
    p.backM += moved;
    if (p.backM > WRONG_WAY_M) p.wrongWay = true;
  } else if (along > -WRONG_WAY_DOT) {
    p.backM = 0;
    p.wrongWay = false;
  }
}

/** When each gate was passed on a drive, and which one it was. */
export interface GateTimes {
  splits: readonly number[];
  /** The gate of each split; left out, they were passed as listed. */
  order?: readonly number[];
}

/** The gate times of a drive given as timed positions, such as a ghost's track. */
export function splitsAlong(course: RaceCourse, samples: ReadonlyArray<{ t: number; x: number; z: number }>): Required<GateTimes> {
  const p = newGateProgress();
  const splits: number[] = [];
  const order: number[] = [];
  const onPass = (gate: number, _l: number, time: number) => {
    splits.push(time);
    order.push(gate);
  };
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    advanceGates(course, p, a.x, a.z, b.x, b.z, a.t, b.t, { onPass });
  }
  return { splits, order };
}
