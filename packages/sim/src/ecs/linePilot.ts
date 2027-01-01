import type { ECSWorld } from '@metro/shared';
import { clamp, flatLength } from '../engine/math';
import type { AgentPhysicsBody } from '../engine/physics';
import { RACER_TUNING } from '../game/content/racerTuning';
import { ribbonTurnSignal, type TrafficObstacle } from '../game/trafficRules';
import { aimAheadM, alongLine, aimOnLine, lateralAt } from '../sim/lineFollow';
import { behindOnLine, keepRight, type LineDriver, passStanding } from '../sim/linePass';
import { evaluateRibbonOvertake } from '../sim/overtakeAvoidance';
import { advanceRibbonIndex, type RibbonProjection, type TrackRibbon, type TrackRibbonSample } from '../sim/racingLine';
import type { WayPast } from './carPasser';
import { type AimAt, aimAtPoint, type CarAbout, lineFreeFor, placesBeside } from './lookAhead';
import { boxOf, freeWay, roomFor, stopLookM, stopShortMs } from './playerCarGuard';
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
  /** Steps until it looks for a place on the road again where one stands in the way; below 0 before the first look. */
  lookInSteps: number;
  /** The place it found last, m to the right of the line, */
  placeM: number;
  /** and how far the way there is free, m; below 0 with nobody in the way. */
  placeFreeM: number;
  placeMs: number;
}

/** The cars about: those that stand are gone round, the others passed or followed. `going` holds the very ones of `all`. */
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
  /** Whether it is in a race now. */
  racing: boolean;
  room?: number;
  defends?: number;
  /** Round a car it stands nose to nose with, or one on a line that is `full`; null when there is none. */
  round: (aim: Readonly<{ x: number; z: number }>, full: boolean) => WayPast | null;
  /** The most it may do on the ways it is about to take, for a car it must not touch. */
  heed?: (ways: readonly AimAt[]) => number;
  /** Whether it looks for another place on the road where a car that stands is in its way. */
  looksAhead?: boolean;
}

/** A place on the road, m to the right of the line, how far the way there is free, and how fast at most (0 or none: any speed). */
type Place = { offLineM: number; freeM: number; mostMs?: number };

/** Drives a car along a racing line among other cars, rivals and street racers alike. */
export class LinePilot {
  private readonly aim = { x: 0, z: 0 };
  /** Whether somebody searched for a place in this step: that takes a while, so the next one waits for their turn. */
  private searched = false;

  public beginStep(): void {
    this.searched = false;
  }

  /** One step; returns whether it closes the inside of a bend to a car behind it. */
  public drive(world: ECSWorld, id: number, kin: KinematicBodyComponent, steer: SteeringComponent, d: LineMemory, ribbon: TrackRibbon, at: Readonly<RibbonProjection>, cars: CarsAbout, go: LineOrders, dt: number): boolean {
    const { body } = kin;
    const { x, y, z } = body.position;
    const speedMs = flatLength(body.velocity.x, body.velocity.z);
    const sample = ribbon.samples[at.sampleIndex];
    const [halfWidth, halfLength] = [body.halfWidth ?? 1, body.halfLength ?? 2.2];
    // Everyone keeps to the line itself; what they decide is only how far off it to go.
    const lineM = lateralAt(go.look, 0, true);
    let driver: LineDriver = { y, speedMs, halfWidth, halfLength, offLineM: at.lateralOffsetM - lateralAt(sample, 0, true), sidewaysMs: body.velocity.x * sample.nx + body.velocity.z * sample.nz, sideM: d.currentLateralOffsetM, wantedM: go.offsetM - lineM, racing: go.racing };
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

    const missM = (offLineM: number): number => at.lateralOffsetM - lateralAt(sample, offLineM, false);
    const along = (offLineM: number): AimAt => {
      const farM = aimPastM(speedMs, missM(offLineM));
      const points = alongLine(ribbon, at, offLineM);
      return (drivenM, out) => {
        points(drivenM + farM, out);
        // Where the line ends it has yet to pick a way: straight on, for all it knows.
        return ribbon.closed || at.s + drivenM + farM < ribbon.totalLengthM;
      };
    };
    const found = this.keptPlace(d, speedMs * dt, () => go.looksAhead ? this.placeAhead(body, go.cornerMs2, stands?.offLineM ?? driver.wantedM, d.placeFreeM < 0 ? d.currentLateralOffsetM : d.placeM, driver.offLineM, along, (offLineM) => alongLine(ribbon, at, offLineM), (aheadM) => roadAt(ribbon.samples[advanceRibbonIndex(ribbon, at.sampleIndex, aheadM)]), cars, id) : null, id);
    if (found) d.currentLateralOffsetM = found.offLineM;
    const free = found?.freeM === Infinity;
    const aheadM = (found ? aimPastM : aimAheadM)(speedMs, missM(d.currentLateralOffsetM));
    const beside = aimOnLine(ribbon, at, aheadM, d.currentLateralOffsetM, false, this.aim);
    if (beside && walkerNear(world, this.aim.x, this.aim.z, LINE.walkerM)) aimOnLine(ribbon, at, aheadM, d.currentLateralOffsetM, true, this.aim);
    // Right in front of a car there is no more line to follow: round it as it stands. Where the line has no room it looks
    // for a way further out at once, as from close by it could not swing out far enough any more.
    const round = free || (stands && !stands.full && speedMs > STANDING.belowMs) ? null : go.round(this.aim, stands?.full === true);
    if (!round) d.passM = 0;
    const to = round ?? this.aim;
    // As far off the line as it is by now, and as it is on its way to.
    const ways = round ? [aimAtPoint(body, round)] : found ? [along(found.offLineM)] : [along(d.currentLateralOffsetM), along(stands?.offLineM ?? driver.wantedM)];
    const targetMs = Math.min(
      decision.targetSpeedMs,
      go.limitMs,
      free ? Infinity : (stands?.limitMs ?? Infinity),
      found?.mostMs || Infinity,
      round ? round.limitMs : found ? stopShortMs(body, found.freeM) : Infinity,
      go.heed?.(ways) ?? Infinity,
      behindOnLine(ribbon, at, driver, id, cars.going, go.brakeMs2, LINE.reactSec),
      oncomingLimit(id, { x, y, z, speedMs, halfLength, halfWidth }, to, cars.going),
    );
    if (round) steer.seek(to.x, to.z, targetMs, TURN_RATE, go.cornerMs2);
    else steer.follow(to.x, to.z, targetMs, TURN_RATE, go.cornerMs2);
    if (keepStandoff(id, kin, d, cars.all, d.passM !== 0, dt)) steer.targetSpeed = 0;
    steer.signal = ribbonTurnSignal(ribbon, at.sampleIndex);
    return decision.defending;
  }

  /** The place found a few steps ago, or from a new look: the ways are long to drive in the head, and what stands stays. */
  private keptPlace(d: LineMemory, drivenM: number, look: () => Place | null, id: number): Place | null {
    if (d.lookInSteps > 0 || (d.lookInSteps === 0 && this.searched)) {
      d.lookInSteps = Math.max(0, d.lookInSteps - 1);
      if (d.placeFreeM < 0) return null;
      d.placeFreeM = Math.max(0, d.placeFreeM - drivenM);
      return { offLineM: d.placeM, freeM: d.placeFreeM, mostMs: d.placeMs };
    }
    const found = look();
    // Not all of them in the same step.
    d.lookInSteps = d.lookInSteps < 0 ? id % STANDING.ahead.everySteps : STANDING.ahead.everySteps - 1;
    d.placeM = found?.offLineM ?? 0;
    d.placeFreeM = found?.freeM ?? -1;
    d.placeMs = found?.mostMs ?? 0;
    return found;
  }

  /**
   * The place on the road to drive at where a car that stands is in the way: the one it wants if that is free after all,
   * else the nearest that is, from all cars about, or the one that is free the furthest. Null with none standing in the way.
   */
  private placeAhead(body: Readonly<AgentPhysicsBody>, cornerMs2: number, wantedM: number, keptM: number, atM: number, along: (offLineM: number) => AimAt, onLine: (offLineM: number) => ReturnType<typeof alongLine>, road: (aheadM: number) => ReturnType<typeof roadAt>, cars: CarsAbout, id: number): Place | null {
    const { x, y, z } = body.position;
    const speedMs = flatLength(body.velocity.x, body.velocity.z);
    const { roomM } = STANDING.ahead;
    const lookM = Math.max(STANDING.ahead.lookM, stopLookM(speedMs));
    const carOf = (o: CarsAbout['all'][number]): CarAbout => ({ x: o.x, y, z: o.z, headingRad: o.headingRad, halfWidth: o.halfWidth ?? 1, halfLength: o.halfLength ?? 2.2, vx: o.vx, vz: o.vz });
    const [fwdX, fwdZ] = [-Math.sin(body.headingRad), -Math.cos(body.headingRad)];
    const standing: CarAbout[] = [];
    for (const o of cars.all) {
      const [dx, dz] = [o.x - x, o.z - z];
      if (o.id === id || Math.abs(o.y - y) > LEVEL_M || dx * dx + dz * dz > (lookM + NEAR_M) ** 2 || dx * fwdX + dz * fwdZ < -NEAR_M || cars.going.includes(o)) continue;
      standing.push(carOf(o));
    }
    if (standing.length === 0) return null;
    const self = boxOf(body);
    const lineFree = (offLineM: number, extraM: number): boolean => lineFreeFor(self, onLine(offLineM), lookM, roomFor(speedMs) + extraM, standing) === Infinity;
    const isClear = (offLineM: number): boolean => lineFree(offLineM, 0) && freeWay(body, cornerMs2, along(offLineM), standing, 0, lookM, ROUGH_M) === Infinity;
    if (isClear(keptM) && isClear(wantedM)) return null;
    this.searched = true;
    // Who moves counts for where to go, not for whether to: the rest of its driving minds those.
    const about = [...standing];
    const reachSec = lookM / Math.max(speedMs, STANDING.belowMs);
    for (const o of cars.going) {
      if (o.id === id || Math.abs(o.y - y) > LEVEL_M || flatLength(o.x - x, o.z - z) > lookM + NEAR_M + flatLength(o.vx, o.vz) * reachSec) continue;
      about.push(carOf(o));
    }
    const freeAt = (offLineM: number, beatM: number): number => freeWay(body, cornerMs2, along(offLineM), about, roomM, lookM, ROUGH_M, beatM);
    const besideThem = road(Math.min(...standing.map((o) => flatLength(o.x - x, o.z - z))));
    // Where it is on its way to comes before a new place.
    const places = [wantedM, keptM, ...placesBeside(wantedM, atM, besideThem, STANDING.ahead)];
    let best: Place = { offLineM: keptM, freeM: freeWay(body, cornerMs2, along(keptM), standing, 0, lookM, ROUGH_M) };
    // One that only goes a bit further is not worth the way over to it: it would pull out and back in again.
    const beats = (offLineM: number, freeM: number): boolean => freeM > best.freeM + Math.abs(offLineM - best.offLineM);
    // But it never stays on a line that leads into a car where another one is free: from there it only has to swing out further.
    let leadsPast = lineFree(keptM, roomM);
    // The line is quickly looked at, the drive takes longer: so only a few are driven, and first where the line is free.
    const { everyM } = STANDING.ahead;
    let drives = STANDING.ahead.drives;
    const blocked: Place[] = [];
    const failed: number[] = [];
    // Hardly moving, it also takes a gap that is only just wide enough, with no more room than it has to keep: at that pace
    // it drives as it does in its head.
    const tight = (): Place | null => {
      if (speedMs > STANDING.ahead.tightMs * 1.25) return null;
      const gap = best.freeM === Infinity ? best : blocked.find(({ offLineM }) => freeWay(body, cornerMs2, along(offLineM), standing, 0, lookM, ROUGH_M) === Infinity);
      return gap ? { offLineM: gap.offLineM, freeM: Infinity, mostMs: STANDING.ahead.tightMs } : null;
    };
    for (const offLineM of places) {
      if (failed.some((m) => Math.abs(m - offLineM) < everyM * 1.5)) continue;
      const lineM = lineFreeFor(self, onLine(offLineM), lookM, roomFor(speedMs) + roomM, standing);
      if (lineM < Infinity) {
        blocked.push({ offLineM, freeM: lineM });
        continue;
      }
      const freeM = freeAt(offLineM, best.freeM);
      if (freeM === Infinity) return { offLineM, freeM };
      failed.push(offLineM);
      if (beats(offLineM, freeM) || (!leadsPast && freeM >= best.freeM - ROUGH_M)) {
        best = { offLineM, freeM };
        leadsPast = true;
      }
      if (--drives === 0) return tight() ?? best;
    }
    const gap = tight();
    if (gap) return gap;
    // None is free: the one whose line is for the longest, if it gets the car further than where it is.
    const furthest = blocked.reduce((a, b) => (b.freeM > a.freeM ? b : a), { offLineM: keptM, freeM: 0 });
    const freeM = Math.min(furthest.freeM, freeAt(furthest.offLineM, best.freeM));
    return beats(furthest.offLineM, freeM) ? { offLineM: furthest.offLineM, freeM } : best;
  }
}

/** How far ahead a driver aims on the way to a place beside a car that stands: a slow one swings out as hard as it can. */
const aimPastM = (speedMs: number, missM: number): number => aimAheadM(speedMs, missM * clamp((speedMs - STANDING.belowMs) / STANDING.belowMs, 0, 1));

/** Between which places the road lies there, m to the right of the line. */
const roadAt = (s: Readonly<TrackRibbonSample>): { fromM: number; toM: number } => ({ fromM: lateralAt(s, -Infinity, false) - s.racingOffsetM, toM: lateralAt(s, Infinity, false) - s.racingOffsetM });

/** Cars further apart in height than this are on different roads, m. */
const LEVEL_M = 2.5;
/** Looking for a place, a way is held against the cars this often, m. */
const ROUGH_M = 1.6;
/** Two cars whose middles are further apart than this do not touch, m. */
const NEAR_M = 9;
/** A body without a car of its own turns this fast, rad/s. */
const TURN_RATE = 3.6;
