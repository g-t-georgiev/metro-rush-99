import type { ECSWorld, EntityId } from '@metro/shared';
import { clamp, flatLength } from '../engine/math';
import type { CitySim } from '../game/citySim';
import { drivingRules } from '../game/content/drivingRules';
import { RACER_TUNING } from '../game/content/racerTuning';
import type { Steps } from '../engine/steps';
import type { RoutePoint } from '../game/roadRoute';
import { roadsFor } from '../game/shortcutRoads';
import { lateralAt, lineSpeed } from '../sim/lineFollow';
import { advanceRibbonIndex, projectOntoRibbon, solveSpeedProfileInto, type TrackRibbon, trackRibbonSteps, type TrackSpeedProfile } from '../sim/racingLine';
import { RoadCorridor } from '../sim/roadCorridor';
import type { KinematicBodyComponent, RoamerBrainComponent, SteeringComponent } from './components';
import { type CarsAbout, type LineOrders, LinePilot } from './linePilot';

const { line: LINE, street: STREET, duel: DUEL, among: AMONG } = RACER_TUNING;
/** Its line's points are this far apart, m. */
const LINE_STEP_M = 5;
/** Its line is worked out this far ahead, m, and on from there with this much of it left. */
const LINE_AHEAD_M = 320;
const LINE_LEFT_M = 130;
/** Further off its line than this, m, or more than this much slower than walking, it gets back on its road first. */
const OFF_LINE_M = 9;
/** Or facing this far away from where it goes (a cosine): in a hairpin the line is round before the car is. */
const FACING_COS = -0.3;
/** How far over it goes to close the inside of a bend (0..1), by its aggression. */
const DEFENDS = 0.65;
const DEFENDS_BETWEEN = [0.35, 0.85] as const;
/** It picks its place on the road for what is this long ahead, s, and at least this far, m. */
const LOOK_SEC = 0.85;
const LOOK_MIN_M = 22;

/** How much a street racer may do: on its own, or racing somebody. */
export interface StreetPace {
  topMs: number;
  grip: number;
  brakeMs2: number;
  confidence: number;
  cornerMs2: number;
  aggression: number;
}

interface StreetLine {
  route: readonly RoutePoint[];
  /** How far along the route it reaches. */
  toIndex: number;
  ribbon: TrackRibbon;
  profile: TrackSpeedProfile | null;
  hint: number;
}

/** A line that is being worked out, some of it each step. */
interface LineJob {
  id: EntityId;
  route: readonly RoutePoint[];
  toIndex: number;
  /** How long the leg is that the racer was on. */
  legM: number;
  steps: Steps<TrackRibbon>;
  ribbon: TrackRibbon | null;
  /** Steps since it was done: a racer who is gone never fetches theirs. */
  waited: number;
}
/** A line nobody has fetched for this many steps is thrown away. */
const UNFETCHED_STEPS = 10;

/** Racing somebody, the player or another street racer. */
export const racesHard = ({ challenged, race }: Readonly<Pick<RoamerBrainComponent, 'challenged' | 'race'>>): boolean => challenged || race === 'race';

/** How fast and how hard a street racer drives; `times` is what the difficulty makes of it. */
export function streetPace(brain: Readonly<RoamerBrainComponent>, times: Readonly<{ topSpeed: number; cornering: number }>): StreetPace {
  const { cornering, aggression } = brain.personality;
  const hard = racesHard(brain);
  const t = hard ? DUEL : STREET;
  return {
    topMs: brain.baseSpeedMs * (hard ? DUEL.topSpeed : brain.race === 'wait' ? AMONG.gather.waitPace : 1) * times.topSpeed,
    grip: t.grip,
    brakeMs2: t.brakeMs2,
    confidence: (t.confidence + cornering * t.confidenceSkill) * times.cornering,
    cornerMs2: t.cornerMs2 + cornering * t.cornerSkillMs2,
    aggression: t.aggression + aggression * t.aggressionSkill,
  };
}

/** Drives street racers along a racing line on the road they planned, a stretch at a time. */
export class StreetPilot {
  private readonly lines = new Map<EntityId, StreetLine>();
  private readonly pilot = new LinePilot();
  /** One new line at a time, and a few of its points a step. */
  private job: LineJob | null = null;
  private corridor: RoadCorridor | null = null;
  private city: CitySim | null = null;

  public beginStep(): void {
    const { job } = this;
    if (!job) return;
    if (job.ribbon) {
      if (++job.waited > UNFETCHED_STEPS) this.job = null;
      return;
    }
    const next = job.steps.next();
    if (next.done) job.ribbon = next.value;
  }

  /** One step along its line; false where it has none, or is too far off it. */
  public drive(world: ECSWorld, city: CitySim, id: EntityId, brain: RoamerBrainComponent, kin: KinematicBodyComponent, steer: SteeringComponent, pace: StreetPace, cars: CarsAbout, round: LineOrders['round'], heed: LineOrders['heed'], dt: number): boolean {
    const { body } = kin;
    const { x, z } = body.position;
    const line = this.lineFor(city, id, brain, x, z);
    if (!line) return false;
    const { ribbon } = line;
    const at = projectOntoRibbon(ribbon, x, z, line.hint);
    line.hint = at.sampleIndex;
    const sample = ribbon.samples[at.sampleIndex];
    const missM = at.lateralOffsetM - lateralAt(sample, brain.currentLateralOffsetM, false);
    const facing = -Math.sin(body.headingRad) * sample.tx - Math.cos(body.headingRad) * sample.tz;
    if (Math.abs(missM) > OFF_LINE_M || facing < FACING_COS || at.s >= ribbon.totalLengthM - 1) return false;
    const speedMs = flatLength(body.velocity.x, body.velocity.z);
    line.profile = solveSpeedProfileInto(ribbon, { topSpeedMs: pace.topMs * (kin.vehicle?.pull.topSpeed ?? 1), mu: pace.grip, brakeDecelMs2: pace.brakeMs2, corneringConfidence: pace.confidence }, line.profile ?? undefined);
    const look = ribbon.samples[advanceRibbonIndex(ribbon, at.sampleIndex, Math.max(LOOK_MIN_M, speedMs * LOOK_SEC))];
    this.pilot.drive(world, id, kin, steer, brain, ribbon, at, cars, {
      look,
      offsetM: lateralAt(look, 0, true),
      speedMs: lineSpeed(ribbon, line.profile, at, speedMs),
      limitMs: Infinity,
      speeds: line.profile.targetSpeeds,
      brakeMs2: pace.brakeMs2,
      cornerMs2: pace.cornerMs2,
      racing: racesHard(brain),
      defends: clamp(pace.aggression * DEFENDS, ...DEFENDS_BETWEEN),
      round,
      heed,
    }, dt);
    return true;
  }

  /** The line along the next stretch of its way, worked out again with a new way or near its end; until that is done it keeps to the old one. */
  private lineFor(city: CitySim, id: EntityId, brain: RoamerBrainComponent, x: number, z: number): StreetLine | null {
    if (city !== this.city) {
      this.city = city;
      const rules = drivingRules('racer');
      this.corridor = new RoadCorridor(city, rules.besideM, roadsFor(city, rules));
      this.lines.clear();
      this.job = null;
    }
    const { route, routeIndex } = brain;
    const line = this.lines.get(id);
    if (line && line.route === route && (line.toIndex >= route.length - 1 || line.ribbon.totalLengthM - line.ribbon.samples[line.hint].s > LINE_LEFT_M)) return line;
    if (this.job?.id === id) {
      if (this.job.route === route) return this.job.ribbon ? this.fetch(this.job, this.job.ribbon, brain, x, z) : (line ?? null);
      this.job = null;
    }
    if (!this.job) this.job = this.begin(id, route, routeIndex, x, z);
    return line ?? null;
  }

  private begin(id: EntityId, route: readonly RoutePoint[], routeIndex: number, x: number, z: number): LineJob | null {
    // From the last point it passed, or from where it is.
    const from = Math.max(0, routeIndex - 1);
    const points: RoutePoint[] = routeIndex > 0 ? [] : [{ x, z, y: route[0]?.y }];
    const start = points[0] ?? route[from];
    const legM = route[routeIndex] ? flatLength(route[routeIndex].x - start.x, route[routeIndex].z - start.z) : 0;
    let [far, to] = [-flatLength(x - start.x, z - start.z), from];
    for (let i = from; i < route.length && far < LINE_AHEAD_M; i++) {
      const last = points[points.length - 1];
      if (last) far += flatLength(route[i].x - last.x, route[i].z - last.z);
      points.push(route[i]);
      to = i;
    }
    const { corridor } = this;
    if (!corridor || far <= LINE_STEP_M * 4) {
      this.lines.delete(id);
      return null;
    }
    const steps = trackRibbonSteps(points, { stepM: LINE_STEP_M, pointsPerStep: LINE.pointsPerStep, swingM: LINE.swingM, roomAt: (px, pz, tx, tz, half, y) => corridor.roomAt(px, pz, tx, tz, half, y), getSurfaceGrip: (px, pz) => corridor.shortcutGrip(px, pz) });
    return { id, route, toIndex: to, legM, steps, ribbon: null, waited: 0 };
  }

  /** Puts a racer on their new line. */
  private fetch({ id, route, toIndex, legM }: LineJob, ribbon: TrackRibbon, brain: RoamerBrainComponent, x: number, z: number): StreetLine | null {
    this.job = null;
    if (ribbon.samples.length < 4) {
      this.lines.delete(id);
      return null;
    }
    // On the leg it drives now: further on it may come back past here.
    const at = projectOntoRibbon(ribbon, x, z, -1, 0, Math.ceil((legM + LOOK_MIN_M) / LINE_STEP_M));
    const made: StreetLine = { route, toIndex, ribbon, profile: null, hint: at.sampleIndex };
    // Where it is now is off the new line by so much: it moves over, and does not jump.
    brain.currentLateralOffsetM = clamp(at.lateralOffsetM - lateralAt(ribbon.samples[at.sampleIndex], 0, true), -OFF_LINE_M, OFF_LINE_M);
    this.lines.set(id, made);
    return made;
  }
}
