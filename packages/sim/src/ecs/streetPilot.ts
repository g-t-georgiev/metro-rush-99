import type { ECSWorld, EntityId } from '@metro/shared';
import { clamp } from '../engine/math';
import type { CitySim } from '../game/citySim';
import { RACER_TUNING } from '../game/content/racerTuning';
import type { RoutePoint } from '../game/roadRoute';
import { lateralAt, lineSpeed } from '../sim/lineFollow';
import { advanceRibbonIndex, buildTrackRibbon, projectOntoRibbon, solveSpeedProfileInto, type TrackRibbon, type TrackSpeedProfile } from '../sim/racingLine';
import { RoadCorridor } from '../sim/roadCorridor';
import type { WayPast } from './carPasser';
import type { KinematicBodyComponent, RoamerBrainComponent, SteeringComponent } from './components';
import { type CarsAbout, LinePilot } from './linePilot';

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
  /** One new line a step, so that none takes long. */
  private mayPlan = true;
  private corridor: RoadCorridor | null = null;
  private city: CitySim | null = null;

  public beginStep(): void {
    this.mayPlan = true;
  }

  /** One step along its line; false where it has none, or is too far off it. */
  public drive(world: ECSWorld, city: CitySim, id: EntityId, brain: RoamerBrainComponent, kin: KinematicBodyComponent, steer: SteeringComponent, pace: StreetPace, cars: CarsAbout, round: (aim: Readonly<{ x: number; z: number }>, full: boolean) => WayPast | null, dt: number): boolean {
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
    const speedMs = Math.hypot(body.velocity.x, body.velocity.z);
    line.profile = solveSpeedProfileInto(ribbon, { topSpeedMs: pace.topMs * (kin.vehicle?.pull.topSpeed ?? 1), mu: pace.grip, brakeDecelMs2: pace.brakeMs2, corneringConfidence: pace.confidence }, line.profile ?? undefined);
    const look = ribbon.samples[advanceRibbonIndex(ribbon, at.sampleIndex, Math.max(LOOK_MIN_M, speedMs * LOOK_SEC))];
    this.pilot.drive(world, id, kin, steer, brain, ribbon, at, cars, {
      look,
      offsetM: lateralAt(look, 0, true),
      speedMs: lineSpeed(ribbon, line.profile, at, speedMs),
      limitMs: Infinity,
      brakeMs2: pace.brakeMs2,
      cornerMs2: pace.cornerMs2,
      aggression: pace.aggression,
      round,
    }, dt);
    return true;
  }

  /** The line along the next stretch of its way, worked out again with a new way or near its end. */
  private lineFor(city: CitySim, id: EntityId, brain: RoamerBrainComponent, x: number, z: number): StreetLine | null {
    if (city !== this.city) {
      this.city = city;
      this.corridor = new RoadCorridor(city, LINE.besideM);
      this.lines.clear();
    }
    const { route, routeIndex } = brain;
    const line = this.lines.get(id);
    if (line && line.route === route && (line.toIndex >= route.length - 1 || line.ribbon.totalLengthM - line.ribbon.samples[line.hint].s > LINE_LEFT_M)) return line;
    if (!this.mayPlan) return line?.route === route ? line : null;
    this.mayPlan = false;
    // From the last point it passed, or from where it is.
    const from = Math.max(0, routeIndex - 1);
    const points: RoutePoint[] = routeIndex > 0 ? [] : [{ x, z, y: route[0]?.y }];
    const start = points[0] ?? route[from];
    const legM = route[routeIndex] ? Math.hypot(route[routeIndex].x - start.x, route[routeIndex].z - start.z) : 0;
    let [far, to] = [-Math.hypot(x - start.x, z - start.z), from];
    for (let i = from; i < route.length && far < LINE_AHEAD_M; i++) {
      const last = points[points.length - 1];
      if (last) far += Math.hypot(route[i].x - last.x, route[i].z - last.z);
      points.push(route[i]);
      to = i;
    }
    const { corridor } = this;
    const ribbon = corridor && far > LINE_STEP_M * 4 ? buildTrackRibbon(points, { stepM: LINE_STEP_M, swingM: LINE.swingM, roomAt: (px, pz, tx, tz, half, y) => corridor.roomAt(px, pz, tx, tz, half, y) }) : null;
    if (!ribbon || ribbon.samples.length < 4) {
      this.lines.delete(id);
      return null;
    }
    // On the leg it drives now: further on it may come back past here.
    const at = projectOntoRibbon(ribbon, x, z, -1, 0, Math.ceil((legM + LOOK_MIN_M) / LINE_STEP_M));
    const made: StreetLine = { route, toIndex: to, ribbon, profile: null, hint: at.sampleIndex };
    // Where it is now is off the new line by so much: it moves over, and does not jump.
    brain.currentLateralOffsetM = clamp(at.lateralOffsetM - lateralAt(ribbon.samples[at.sampleIndex], 0, true), -OFF_LINE_M, OFF_LINE_M);
    this.lines.set(id, made);
    return made;
  }
}
