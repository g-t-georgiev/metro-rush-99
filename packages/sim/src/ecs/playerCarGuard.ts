import type { AgentPhysicsBody, RaycastVehicle } from '../engine/physics';
import { clamp, flatLength } from '../engine/math';
import { RACER_TUNING } from '../game/content/racerTuning';
import type { CarFootprint } from '../game/trafficRules';
import { vehicleHeading } from '../sim/aiDriver';
import { minTurnRadiusFor } from './agentSystems';
import type { KinematicBodyComponent, SteeringComponent } from './components';
import { carsTouch, freeBehind } from './traffic/wayPast';

const { standing: STANDING } = RACER_TUNING;
const { player: RULES } = STANDING;
/** One step of the drive in its head, m. */
const STEP_M = 0.8;
/** Touching the car already, it may go on at this speed, m/s, if that leads away from it. */
const OFF_MS = 2;

/** Writes the point a driver steers for once it has driven so many metres on; false where it goes straight on. */
export type AimAt = (drivenM: number, out: { x: number; z: number }) => boolean;

/** Steering for one point, and straight on past it. */
export function aimAtPoint(body: Readonly<AgentPhysicsBody>, to: Readonly<{ x: number; z: number }>): AimAt {
  const farM = flatLength(to.x - body.position.x, to.z - body.position.z);
  return (drivenM, out) => {
    out.x = to.x;
    out.z = to.z;
    return drivenM < farM - STEP_M * 2;
  };
}

/**
 * Keeps street racers from pushing the player's standing car. Each drives its
 * way on in its head as far as it takes to stop, and brakes for the car where
 * that ends in it. A car that is pushed after all still counts as standing.
 */
export class PlayerCarGuard {
  private readonly car: CarFootprint = { x: 0, y: 0, z: 0, headingRad: 0, halfWidth: 1, halfLength: 2.2 };
  private readonly aim = { x: 0, z: 0 };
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
    const speedMs = flatLength(body.velocity.x, body.velocity.z);
    const lookM = (speedMs * speedMs) / (2 * RULES.brakeMs2) + speedMs * RULES.reactSec + RULES.gapM + STEP_M * 2;
    if (flatLength(car.x - body.position.x, car.z - body.position.z) > lookM + (body.halfLength ?? 2.2) + car.halfLength + 2) return Infinity;
    // As wide and as late as it turns at this speed, and as tight as it will once it slows down.
    const tightM = minTurnRadiusFor(body);
    return Math.min(this.limitOn(body, speedMs, lookM, tightM, 0, aimAt), this.limitOn(body, speedMs, lookM, Math.max(tightM, (speedMs * speedMs) / cornerMs2), speedMs * RULES.steerSec, aimAt));
  }

  /** The same for one way of turning: on circles of `circleM` at the tightest, and only once it has driven `lateM` on. */
  private limitOn(body: Readonly<AgentPhysicsBody>, speedMs: number, lookM: number, circleM: number, lateM: number, aimAt: AimAt): number {
    const { car } = this;
    const at = boxOf(body);
    const before = flatLength(car.x - at.x, car.z - at.z);
    const roomM = RULES.roomM + speedMs * RULES.roomSec;
    const touches = carsTouch(at, car, RULES.roomM);
    for (let drivenM = 0; drivenM < lookM; ) {
      if (drivenM >= lateM && aimAt(drivenM, this.aim)) {
        const wish = Math.atan2(at.x - this.aim.x, at.z - this.aim.z);
        at.headingRad += clamp(Math.atan2(Math.sin(wish - at.headingRad), Math.cos(wish - at.headingRad)), -STEP_M / circleM, STEP_M / circleM);
      }
      at.x -= Math.sin(at.headingRad) * STEP_M;
      at.z -= Math.cos(at.headingRad) * STEP_M;
      drivenM += STEP_M;
      if (touches) return flatLength(car.x - at.x, car.z - at.z) > before ? OFF_MS : 0;
      if (carsTouch(at, car, roomM)) return Math.sqrt(2 * RULES.brakeMs2 * Math.max(0, drivenM - STEP_M - RULES.gapM - speedMs * RULES.reactSec));
    }
    return Infinity;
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

const boxOf = ({ position: { x, y, z }, headingRad, halfWidth = 1, halfLength = 2.2 }: Readonly<AgentPhysicsBody>): CarFootprint => ({ x, y, z, headingRad, halfWidth, halfLength });
