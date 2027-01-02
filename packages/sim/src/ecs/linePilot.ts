import type { ECSWorld } from '@metro/shared';
import { flatLength } from '../engine/math';
import { RACER_TUNING } from '../game/content/racerTuning';
import { ribbonTurnSignal } from '../game/trafficRules';
import { aimOnLine, aimPastM, alongLine, lateralAt } from '../sim/lineFollow';
import { behindOnLine, keepRight, type LineDriver } from '../sim/linePass';
import { shutDoor } from '../sim/overtakeAvoidance';
import type { RibbonProjection, TrackRibbon, TrackRibbonSample, TrackSpeedProfile } from '../sim/racingLine';
import type { WayPast } from './carPasser';
import type { KinematicBodyComponent, SteeringComponent } from './components';
import { type LineWayMemory, LineWays } from './driving/lineWays';
import { type AimAt, aimAtPoint } from './lookAhead';
import { type BoxedCar, keepStandoff, type StandoffDriver } from './rivals/standoff';
import { walkerNear } from './walkersNear';

const { line: LINE, standing: STANDING } = RACER_TUNING;

/** What a driver on a racing line keeps in mind. */
export interface LineMemory extends StandoffDriver, LineWayMemory {
  overtaking: boolean;
  passM: number;
}

/** The cars about; `going` holds the very ones of `all` that do not stand. */
export interface CarsAbout {
  all: readonly Readonly<BoxedCar>[];
  going: readonly Readonly<BoxedCar>[];
}

export interface LineOrders {
  /** The line's sample a little way ahead, for which it picks its place on the road. */
  look: Readonly<TrackRibbonSample>;
  /** Where on the road it would like to be there, m to the right of the middle. */
  offsetM: number;
  /** The most it may do, by its line and for whatever else. */
  speedMs: number;
  limitMs: number;
  /** What the line allows at each of its samples, m/s. */
  speeds: TrackSpeedProfile['targetSpeeds'];
  brakeMs2: number;
  /** How hard it corners off its line, m/s². */
  cornerMs2: number;
  /** Whether it is in a race now. */
  racing: boolean;
  /** Times the room it leaves others, and how far over it goes to close the inside of a bend (0..1). */
  room?: number;
  defends?: number;
  /** It pushes past the player's car rather than wait for good. */
  shoves?: boolean;
  /** Round a car it stands nose to nose with, or one on a line that is `full`; null when there is none. */
  round: (aim: Readonly<{ x: number; z: number }>, full: boolean) => WayPast | null;
  /** The most it may do on the ways it is about to take, for a car it must not touch. */
  heed?: (ways: readonly AimAt[]) => number;
}

/** Drives a car along a racing line among other cars, rivals and street racers alike. */
export class LinePilot {
  private readonly aim = { x: 0, z: 0 };
  private readonly ways = new LineWays();

  /** One step; returns whether it closes the inside of a bend to a car behind it. */
  public drive(world: ECSWorld, id: number, kin: KinematicBodyComponent, steer: SteeringComponent, d: LineMemory, ribbon: TrackRibbon, at: Readonly<RibbonProjection>, cars: CarsAbout, go: LineOrders, dt: number): boolean {
    const { body } = kin;
    const { x, y, z } = body.position;
    const speedMs = flatLength(body.velocity.x, body.velocity.z);
    const sample = ribbon.samples[at.sampleIndex];
    // Everyone keeps to the line itself; what they decide is only how far off it to go.
    const lineM = lateralAt(go.look, 0, true);
    const shut = shutDoor({ selfId: id, x, y, z, vx: body.velocity.x, vz: body.velocity.z, preferredOffsetM: go.offsetM, sample, obstacles: cars.going }, go.defends ?? 0);
    const offLineM = at.lateralOffsetM - lateralAt(sample, 0, true);
    let driver: LineDriver = { y, speedMs, halfWidth: body.halfWidth ?? 1, halfLength: body.halfLength ?? 2.2, offLineM, sideM: d.currentLateralOffsetM, wantedM: (shut ?? go.offsetM) - lineM, racing: go.racing };
    const right = keepRight(ribbon, at, driver, id, cars.going, LINE.oncoming);
    if (right !== null) driver = { ...driver, wantedM: right };
    this.ways.choose(d, kin, { id, ribbon, at, offLineM, wantedM: driver.wantedM, speeds: go.speeds, speedMs: go.limitMs, cornerMs2: go.cornerMs2, room: go.room ?? 1, shoves: go.shoves ?? false }, cars.all, dt);
    d.overtaking = d.wayAside && d.wayClear;

    const aheadM = aimPastM(speedMs, at.lateralOffsetM - lateralAt(sample, d.currentLateralOffsetM, false));
    const beside = aimOnLine(ribbon, at, aheadM, d.currentLateralOffsetM, false, this.aim);
    if (beside && walkerNear(world, this.aim.x, this.aim.z, LINE.walkerM)) aimOnLine(ribbon, at, aheadM, d.currentLateralOffsetM, true, this.aim);
    // Right in front of a car with no way past it on the line: round it as it stands.
    const round = d.wayClear || speedMs > STANDING.belowMs * 2 ? null : go.round(this.aim, true);
    if (!round) d.passM = 0;
    const to = round ?? this.aim;
    const goingTo = alongLine(ribbon, at, d.wayAside ? d.waySideM : driver.wantedM);
    const way: AimAt = round ? aimAtPoint(body, round) : (drivenM, out) => {
      goingTo(drivenM + aheadM, out);
      // Where the line ends it has yet to pick a way: straight on, for all it knows.
      return ribbon.closed || at.s + drivenM + aheadM < ribbon.totalLengthM;
    };
    const targetMs = Math.min(
      go.speedMs,
      go.limitMs,
      round ? round.limitMs : d.wayLimitMs,
      // A way that is free is free of the player's car too, and driven as the car really turns.
      (round || !d.wayClear || speedMs < STANDING.belowMs ? go.heed?.([way]) : undefined) ?? Infinity,
      // So it is of those that move: past them it may steer back in, and is not to brake for them then.
      d.wayClear ? Infinity : behindOnLine(ribbon, at, { ...driver, sideM: d.currentLateralOffsetM }, id, cars.going, go.brakeMs2, LINE.reactSec),
    );
    if (round) steer.seek(to.x, to.z, targetMs, TURN_RATE, go.cornerMs2);
    else steer.follow(to.x, to.z, targetMs, TURN_RATE, go.cornerMs2);
    if (keepStandoff(id, kin, d, cars.all, d.passM !== 0, dt)) steer.targetSpeed = 0;
    steer.signal = ribbonTurnSignal(ribbon, at.sampleIndex);
    return shut !== null;
  }
}

/** A body without a car of its own turns this fast, rad/s. */
const TURN_RATE = 3.6;
