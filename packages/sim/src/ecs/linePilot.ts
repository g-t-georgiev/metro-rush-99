import type { ECSWorld } from '@metro/shared';
import { flatLength } from '../engine/math';
import { RACER_TUNING } from '../game/content/racerTuning';
import { ribbonTurnSignal, type TrafficObstacle } from '../game/trafficRules';
import { aimAheadM, aimOnLine, lateralAt } from '../sim/lineFollow';
import { behindOnLine, keepRight, type LineDriver, passStanding } from '../sim/linePass';
import { evaluateRibbonOvertake } from '../sim/overtakeAvoidance';
import type { RibbonProjection, TrackRibbon, TrackRibbonSample } from '../sim/racingLine';
import type { WayPast } from './carPasser';
import { type AimAt, aimAtPoint } from './playerCarGuard';
import type { KinematicBodyComponent, SteeringComponent } from './components';
import { oncomingLimit } from './rivals/raceManners';
import { type BoxedCar, keepStandoff, type StandoffDriver } from './rivals/standoff';
import { walkerNear } from './walkersNear';

const { line: LINE, standing: STANDING } = RACER_TUNING;

/** What a driver on a racing line keeps in mind. */
export interface LineMemory extends StandoffDriver {
  /** How far to the right of the line it is on its way to, to pass or to keep a lane of its own, m. */
  currentLateralOffsetM: number;
  overtaking: boolean;
  drafting: boolean;
  passM: number;
}

/** The cars about: those that stand are gone round, the others passed or followed. */
export interface CarsAbout {
  all: readonly Readonly<BoxedCar>[];
  going: readonly Readonly<BoxedCar>[];
  standing: readonly Readonly<TrafficObstacle>[];
}

export interface LineOrders {
  /** The line's sample a little way ahead, for which it picks its place on the road. */
  look: Readonly<TrackRibbonSample>;
  /** Where on the road it would like to be there, m to the right of the middle. */
  offsetM: number;
  /** The most it may do, by its line and for whatever else. */
  speedMs: number;
  limitMs: number;
  brakeMs2: number;
  /** How hard it corners off its line, m/s². */
  cornerMs2: number;
  aggression: number;
  room?: number;
  defends?: number;
  /** Round a car it stands nose to nose with, or one on a line that is `full`; null when there is none. */
  round: (aim: Readonly<{ x: number; z: number }>, full: boolean) => WayPast | null;
  /** The most it may do on the ways it is about to take, for a car it must not touch. */
  heed?: (ways: readonly AimAt[]) => number;
}

/** Drives a car along a racing line among other cars, rivals and street racers alike. */
export class LinePilot {
  private readonly aim = { x: 0, z: 0 };

  /** One step; returns whether it closes the inside of a bend to a car behind it. */
  public drive(world: ECSWorld, id: number, kin: KinematicBodyComponent, steer: SteeringComponent, d: LineMemory, ribbon: TrackRibbon, at: Readonly<RibbonProjection>, cars: CarsAbout, go: LineOrders, dt: number): boolean {
    const { body } = kin;
    const { x, y, z } = body.position;
    const speedMs = flatLength(body.velocity.x, body.velocity.z);
    const sample = ribbon.samples[at.sampleIndex];
    const [halfWidth, halfLength] = [body.halfWidth ?? 1, body.halfLength ?? 2.2];
    // Everyone keeps to the line itself; what they decide is only how far off it to go.
    const lineM = lateralAt(go.look, 0, true);
    let driver: LineDriver = { y, speedMs, halfWidth, halfLength, offLineM: at.lateralOffsetM - lateralAt(sample, 0, true), sidewaysMs: body.velocity.x * sample.nx + body.velocity.z * sample.nz, sideM: d.currentLateralOffsetM, wantedM: go.offsetM - lineM };
    const right = keepRight(ribbon, at, driver, id, cars.going, LINE.oncoming);
    if (right !== null) driver = { ...driver, wantedM: right };
    const stands = passStanding(ribbon, at, driver, cars.standing, STANDING.pass);
    // Round a car that stands there it goes on from where it is, if that is nearer to the way past.
    const fromM = stands && Math.abs(stands.offLineM - driver.offLineM) < Math.abs(stands.offLineM - d.currentLateralOffsetM) ? driver.offLineM : d.currentLateralOffsetM;
    const decision = evaluateRibbonOvertake({
      selfId: id, x, y, z, vx: body.velocity.x, vz: body.velocity.z, headingRad: body.headingRad,
      preferredOffsetM: lineM + (stands?.offLineM ?? driver.wantedM),
      currentOffsetM: lineM + fromM,
      sample,
      targetSpeedMs: go.speedMs,
      aggression: go.aggression,
      room: go.room,
      defends: go.defends,
      obstacles: cars.going,
      sideMs: stands || right !== null ? STANDING.pass.sideMs : undefined,
      settled: stands !== null,
      dt,
    });
    d.currentLateralOffsetM = decision.lateralOffsetM - lineM;
    d.overtaking = decision.overtaking;
    d.drafting = decision.drafting;

    const aheadM = aimAheadM(speedMs, at.lateralOffsetM - lateralAt(sample, d.currentLateralOffsetM, false));
    const beside = aimOnLine(ribbon, at, aheadM, d.currentLateralOffsetM, false, this.aim);
    if (beside && walkerNear(world, this.aim.x, this.aim.z, LINE.walkerM)) aimOnLine(ribbon, at, aheadM, d.currentLateralOffsetM, true, this.aim);
    // Right in front of a car there is no more line to follow: round it as it stands. Where the line has no room it looks
    // for a way further out at once, as from close by it could not swing out far enough any more.
    const round = stands && !stands.full && speedMs > STANDING.belowMs ? null : go.round(this.aim, stands?.full === true);
    if (!round) d.passM = 0;
    const to = round ?? this.aim;
    const along = (offLineM: number): AimAt => (drivenM, out) => {
      aimOnLine(ribbon, { ...at, s: at.s + drivenM }, aheadM, offLineM, false, out);
      // Where the line ends it has yet to pick a way: straight on, for all it knows.
      return ribbon.closed || at.s + drivenM + aheadM < ribbon.totalLengthM;
    };
    // As far off the line as it is by now, and as it is on its way to.
    const ways = round ? [aimAtPoint(body, round)] : [along(d.currentLateralOffsetM), along(stands?.offLineM ?? driver.wantedM)];
    const targetMs = Math.min(
      decision.targetSpeedMs,
      go.limitMs,
      stands?.limitMs ?? Infinity,
      round?.limitMs ?? Infinity,
      go.heed?.(ways) ?? Infinity,
      behindOnLine(ribbon, at, driver, id, cars.going, go.brakeMs2),
      oncomingLimit(id, { x, y, z, speedMs, halfLength, halfWidth }, to, cars.going),
    );
    if (round) steer.seek(to.x, to.z, targetMs, TURN_RATE, go.cornerMs2);
    else steer.follow(to.x, to.z, targetMs, TURN_RATE, go.cornerMs2);
    if (keepStandoff(id, kin, d, cars.all, d.passM !== 0, dt)) steer.targetSpeed = 0;
    steer.signal = ribbonTurnSignal(ribbon, at.sampleIndex);
    return decision.defending;
  }
}

/** A body without a car of its own turns this fast, rad/s. */
const TURN_RATE = 3.6;
