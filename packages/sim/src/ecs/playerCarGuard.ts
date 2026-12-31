import type { AgentPhysicsBody, RaycastVehicle } from '../engine/physics';
import { flatLength } from '../engine/math';
import { RACER_TUNING } from '../game/content/racerTuning';
import type { CarFootprint } from '../game/trafficRules';
import { vehicleHeading } from '../sim/aiDriver';
import { minTurnRadiusFor } from './agentSystems';
import type { KinematicBodyComponent, SteeringComponent } from './components';
import { type AimAt, type CarAbout, driveStep, freeFor, STEP_M } from './lookAhead';
import { carsTouch, freeBehind } from './traffic/wayPast';

const { standing: STANDING } = RACER_TUNING;
const { player: RULES } = STANDING;
/** Touching the car already, it may go on at this speed, m/s, if that leads away from it. */
const OFF_MS = 2;

/** How far ahead a racer has to look so as to be able to stop, m. */
export function stopLookM(speedMs: number): number {
  return (speedMs * speedMs) / (2 * RULES.brakeMs2) + speedMs * RULES.reactSec + RULES.gapM + STEP_M * 2;
}

/** How much room a racer keeps, m: the more, the faster it is. */
export const roomFor = (speedMs: number): number => RULES.roomM + speedMs * RULES.roomSec;

/** How far a racer's way is free of `cars`, m, with `extraM` more room than it has to keep: driven as wide and as late as it turns at this speed, and as tight as it will once it slows down. A way that is free no further than `beatM` is not looked at any closer. */
export function freeWay(body: Readonly<AgentPhysicsBody>, cornerMs2: number, aimAt: AimAt, cars: readonly Readonly<CarAbout>[], extraM: number, leastLookM = 0, stepM = STEP_M, beatM = 0): number {
  const speedMs = flatLength(body.velocity.x, body.velocity.z);
  const lookM = Math.max(leastLookM, stopLookM(speedMs));
  const self = boxOf(body);
  const near = cars.filter((o) => flatLength(o.x - self.x, o.z - self.z) < lookM + flatLength(o.vx, o.vz) * (lookM / Math.max(speedMs, 3)) + self.halfLength + o.halfLength + 2);
  if (near.length === 0) return Infinity;
  const tightM = minTurnRadiusFor(body);
  const drive = { speedMs, lookM, circleM: tightM, lateM: 0, roomM: roomFor(speedMs) + extraM, stepM };
  const freeM = freeFor(self, aimAt, drive, near);
  return freeM <= beatM ? freeM : Math.min(freeM, freeFor(self, aimAt, { ...drive, circleM: Math.max(tightM, (speedMs * speedMs) / cornerMs2), lateM: speedMs * RULES.steerSec }, near));
}

/** How fast it may go at most to stop within the `freeM` it has. */
export function stopShortMs(body: Readonly<AgentPhysicsBody>, freeM: number): number {
  const speedMs = flatLength(body.velocity.x, body.velocity.z);
  return freeM === Infinity ? Infinity : Math.sqrt(2 * RULES.brakeMs2 * Math.max(0, freeM - RULES.gapM - speedMs * RULES.reactSec));
}

/**
 * Keeps street racers from pushing the player's standing car. Each drives its
 * way on in its head as far as it takes to stop, and brakes for the car where
 * that ends in it. A car that is pushed after all still counts as standing.
 */
export class PlayerCarGuard {
  private readonly car: CarAbout = { x: 0, y: 0, z: 0, headingRad: 0, halfWidth: 1, halfLength: 2.2, vx: 0, vz: 0 };
  private stoodSec = Infinity;

  /** Whether the player's car stands, once a step. */
  public begin(player: RaycastVehicle, dt: number): void {
    const { position, velocity, config } = player;
    this.stoodSec = flatLength(velocity.x, velocity.z) < RULES.belowMs ? 0 : this.stoodSec + dt;
    Object.assign(this.car, { x: position.x, y: position.y, z: position.z, headingRad: vehicleHeading(player), halfWidth: config.halfWidth, halfLength: config.halfLength });
  }

  /** How fast a car may go at most so as to stop short of the player's, on the way that `aimAt` leads it. */
  public limitMs(body: Readonly<AgentPhysicsBody>, cornerMs2: number, aimAt: AimAt): number {
    if (this.stoodSec > RULES.stillSec) return Infinity;
    const { car } = this;
    if (carsTouch(boxOf(body), car, RULES.roomM)) return this.leadsOff(body, aimAt) ? OFF_MS : 0;
    return stopShortMs(body, freeWay(body, cornerMs2, aimAt, [car], 0));
  }

  /** Whether one step on takes a car away from the player's. */
  private leadsOff(body: Readonly<AgentPhysicsBody>, aimAt: AimAt): boolean {
    const { car } = this;
    const at = boxOf(body);
    const before = flatLength(car.x - at.x, car.z - at.z);
    driveStep(at, 0, aimAt, minTurnRadiusFor(body), 0);
    return flatLength(car.x - at.x, car.z - at.z) > before;
  }

  /** Stops it for good where it may go no further, instead of letting it roll on; never lets it back into the car either; and one that is held in front of it for a while, `heldSec`, backs off for room to swing out. Returns how long it is held now. */
  public holdBack(kin: KinematicBodyComponent, steer: SteeringComponent, limitMs: number, heldSec: number, others: readonly Readonly<CarFootprint>[], dt: number): number {
    if (this.stoodSec > RULES.stillSec) return 0;
    const { body } = kin;
    const self = boxOf(body);
    if (kin.reverseSec > 0) {
      if (!freeBehind(self, RULES.behindM, [this.car])) kin.reverseSec = 0;
      return 0;
    }
    steer.hold = limitMs === 0;
    if (limitMs > STANDING.belowMs || flatLength(body.velocity.x, body.velocity.z) > RULES.belowMs) return 0;
    if (heldSec < RULES.backAfterSec) return heldSec + dt;
    if (!freeBehind(self, RULES.behindM, others)) return heldSec;
    kin.reverseSec = STANDING.backSec;
    return 0;
  }
}

export const boxOf = ({ position: { x, y, z }, headingRad, halfWidth = 1, halfLength = 2.2 }: Readonly<AgentPhysicsBody>): CarFootprint => ({ x, y, z, headingRad, halfWidth, halfLength });
