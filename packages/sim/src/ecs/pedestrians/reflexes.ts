import type { CitySim } from '../../game/citySim';
import { PEOPLE_TUNING } from '../../game/content/peopleTuning';
import { isDiveThreat, isHonkedAt, isHopThreat, pickDive, stepClear } from '../../game/pedestrianRules';
import type { PedestrianBrainComponent } from '../components';
import type { HonkEvent } from '../events';
import type { Hazard, HazardField } from './hazards';

const { dive: DIVE, startle: STARTLE } = PEOPLE_TUNING;

/** Nothing further off makes anyone move. */
const REACH_M = Math.max(DIVE.rangeM, STARTLE.rangeM);

export type Reaction = 'dive' | 'startle';

/** What people do about a vehicle at once: leap out of its way, or start at it or its horn. */
export class PedestrianReflexes {
  constructor(private readonly field: HazardField) {}

  /** Starts a leap or a startled hop if there is cause for one; says which. */
  public react(ped: PedestrianBrainComponent, hazards: readonly Hazard[], honks: readonly HonkEvent[], city: CitySim | undefined, onRoad?: (x: number, z: number) => boolean): Reaction | null {
    if (ped.diveTimer > 0) return null;
    const { x, y, z } = ped.position;
    let hopped = false;
    // A vehicle bearing down on them: a sideways leap out of its path. One coming nearby: a startled hop and a look.
    for (const hz of hazards) {
      if (Math.abs(x - hz.x) > REACH_M || Math.abs(z - hz.z) > REACH_M) continue;
      if (isDiveThreat(x, z, hz) && this.field.canSee(city, x, z, hz.x, hz.z)) {
        ped.diveTimer = ped.diveDuration;
        ped.hopTimer = 0;
        const leap = pickDive(x, z, hz, onRoad);
        ped.diveVel.x = leap.x;
        ped.diveVel.z = leap.z;
        ped.headingRad = Math.atan2(-leap.x, -leap.z);
        ped.scare.x = hz.x;
        ped.scare.z = hz.z;
        return 'dive';
      }
      if (!hopped && this.mayHop(ped) && isHopThreat(x, z, hz) && this.field.canSee(city, x, z, hz.x, hz.z)) {
        this.hop(ped, hz.x, hz.z, STARTLE.restSec);
        hopped = true;
      }
    }
    if (hopped) return 'startle';
    if (!this.mayHop(ped)) return null;
    for (const h of honks) {
      if (Math.abs((h.y ?? 0) - y) > 2.8 || !isHonkedAt(x, z, h) || !this.field.canSee(city, x, z, h.x, h.z)) continue;
      this.hop(ped, h.x, h.z, STARTLE.hornRestSec);
      return 'startle';
    }
    return null;
  }

  /** Carries a leap on (true: they are in the air and do nothing else), or a hop. */
  public animate(ped: PedestrianBrainComponent, dt: number): boolean {
    if (ped.diveTimer > 0) {
      ped.diveTimer = Math.max(0, ped.diveTimer - dt);
      ped.position.x += ped.diveVel.x * dt;
      ped.position.z += ped.diveVel.z * dt;
      ped.position.y = Math.sin((1 - ped.diveTimer / ped.diveDuration) * Math.PI) * DIVE.heightM;
      return true;
    }
    ped.hopTimer = Math.max(0, ped.hopTimer - dt);
    ped.position.y = ped.hopTimer > 0 ? Math.sin((1 - ped.hopTimer / ped.hopDuration) * Math.PI) * STARTLE.heightM : 0;
    return false;
  }

  /**
   * Whatever else happened, nobody is touched: someone a vehicle would still
   * reach in a moment slips aside just fast enough. True when they had to.
   */
  public keepClear(ped: PedestrianBrainComponent, hazards: readonly Hazard[], dt: number, isBlocked?: (x: number, z: number) => boolean): boolean {
    let moved = false;
    const vx = ped.diveTimer > 0 ? ped.diveVel.x : 0;
    const vz = ped.diveTimer > 0 ? ped.diveVel.z : 0;
    for (const hz of hazards) {
      const to = stepClear(ped.position.x, ped.position.z, vx, vz, hz, dt, isBlocked);
      if (!to) continue;
      ped.position.x = to.x;
      ped.position.z = to.z;
      moved = true;
    }
    return moved;
  }

  private mayHop(ped: PedestrianBrainComponent): boolean {
    return ped.hopTimer <= 0 && ped.hopCooldown <= 0;
  }

  private hop(ped: PedestrianBrainComponent, fromX: number, fromZ: number, restSec: number): void {
    ped.hopTimer = ped.hopDuration;
    ped.hopCooldown = restSec;
    ped.headingRad = Math.atan2(ped.position.x - fromX, ped.position.z - fromZ);
    ped.scare.x = fromX;
    ped.scare.z = fromZ;
  }
}
