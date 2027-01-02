import { flatLength } from '../../engine/math';
import type { AgentPhysicsBody } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';
import { inTeamFrame, type TeamFrame } from '../../game/policeTactics';
import type { PoliceBrainComponent, SteeringComponent } from '../components';
import type { PoliceDriving } from './policeDriving';
import type { PoliceState } from './policeState';

/** It steers for a point this far ahead, m. */
const AIM_AHEAD_M = 14;
/** Across the street enough: its nose this near to square to it (cosine). */
const BROADSIDE_COS = 0.35;
/** This near the player's own line it stands in their way, m. */
const IN_THE_WAY_M = 1;
/** Slow enough to swing round, over its speed for that, m/s. */
const SLOWED_MS = 1.5;
const TURN_RATE = 3.6;

/** Drives a cop that comes at the player from the front, as FrontDesk decided. */
export class FrontDriver {
  constructor(private readonly state: PoliceState, private readonly driving: PoliceDriving) {}

  /** `f` is the player. False if it is to go on as in any chase. */
  public drive(city: CitySim, p: PoliceBrainComponent, body: Readonly<AgentPhysicsBody>, f: Readonly<TeamFrame>, chaseMs: number, cornerAccel: number, steer: SteeringComponent): boolean {
    switch (p.front) {
      case 'none':
      case 'come':
        return false;
      case 'swing':
        this.swing(city, p, body, f, cornerAccel, steer);
        return true;
      case 'hold':
        this.keepLane(city, p, body, f, this.state.tuning.front.holdMs, cornerAccel, steer);
        return true;
      case 'ram': {
        const { ramMs } = this.state.tuning.front;
        const { x, z } = body.position;
        const sec = flatLength(f.x - x, f.z - z) / Math.max(1, f.speedMs + flatLength(body.velocity.x, body.velocity.z));
        steer.seek(f.x + f.dirX * f.speedMs * sec, f.z + f.dirZ * f.speedMs * sec, Math.min(ramMs, chaseMs), TURN_RATE, cornerAccel);
        steer.contact = 'wanted';
        return true;
      }
    }
  }

  /** Brakes in its lane, then turns across the player's line and stands there. */
  private swing(city: CitySim, p: PoliceBrainComponent, body: Readonly<AgentPhysicsBody>, f: Readonly<TeamFrame>, cornerAccel: number, steer: SteeringComponent): void {
    const { swingMs } = this.state.tuning.front;
    const ownMs = flatLength(body.velocity.x, body.velocity.z);
    if (!p.frontTurning) {
      const { rightM } = inTeamFrame(f, body.position.x, body.position.z);
      p.side = rightM > 0 ? -1 : 1;
      if (ownMs > swingMs + SLOWED_MS) return this.keepLane(city, p, body, f, swingMs, cornerAccel, steer);
      p.frontTurning = true;
    }
    const { rightM } = inTeamFrame(f, body.position.x, body.position.z);
    const nose = -Math.sin(body.headingRad) * f.dirX - Math.cos(body.headingRad) * f.dirZ;
    if (p.frontStands || (Math.abs(nose) < BROADSIDE_COS && rightM * p.side > -IN_THE_WAY_M)) {
      p.frontStands = true;
      steer.stop();
      steer.hold = true;
      return;
    }
    steer.seek(body.position.x - f.dirZ * p.side * AIM_AHEAD_M, body.position.z + f.dirX * p.side * AIM_AHEAD_M, swingMs, TURN_RATE, cornerAccel);
  }

  private keepLane(city: CitySim, p: PoliceBrainComponent, body: Readonly<AgentPhysicsBody>, f: Readonly<TeamFrame>, speedMs: number, cornerAccel: number, steer: SteeringComponent): void {
    this.driving.limitMs = Infinity;
    const to = this.driving.pass(city, p, body, { x: body.position.x - f.dirX * AIM_AHEAD_M, z: body.position.z - f.dirZ * AIM_AHEAD_M });
    steer.seek(to.x, to.z, Math.min(speedMs, this.driving.limitMs), TURN_RATE, cornerAccel);
  }
}
