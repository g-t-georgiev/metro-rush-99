import { MISSION_RULES } from './content/missionRules';

/**
 * Stunt score for the `stunt` mission kind: points for air time and for
 * drifting, a landing bonus for long jumps, and a chain multiplier that grows
 * while the stunts keep coming and drops on a crash. Pure: the sim feeds it
 * the car's state each step (MissionSystem).
 */

const STUNT = MISSION_RULES.stunt;
/** A hit this hard (m/s of speed change) ends the chain. */
export const CRASH_DELTA_V = STUNT.crashMs;

export interface StuntInput {
  airborne: boolean;
  drifting: boolean;
  /** Ground speed, m/s. */
  speedMs: number;
  /** Speed lost to a hit this step, m/s. */
  impactDeltaV: number;
}

export class StuntMeter {
  private airSec = 0;
  private chainSec = 0;
  private gapSec = 0;

  /** The chain multiplier now (1 to `chainMax`). */
  public get multiplier(): number {
    return Math.min(STUNT.chainMax, 1 + this.chainSec * STUNT.chainPerSec);
  }

  public reset(): void {
    this.airSec = 0;
    this.chainSec = 0;
    this.gapSec = 0;
  }

  /** Points earned this step. */
  public step(s: StuntInput, dt: number): number {
    if (s.impactDeltaV > CRASH_DELTA_V) {
      this.reset();
      return 0;
    }
    let base = 0;
    let stunting = false;
    if (s.airborne && s.speedMs > 5) {
      this.airSec += dt;
      if (this.airSec > STUNT.airMinSec) {
        base += STUNT.airPointsPerSec * dt;
        stunting = true;
      }
    } else if (!s.airborne) {
      if (this.airSec > 1) base += STUNT.landingPointsPerSec * this.airSec;
      this.airSec = 0;
    }
    if (s.drifting && !s.airborne && s.speedMs > 8) {
      base += STUNT.driftPointsPerSec * (s.speedMs / 20) * dt;
      stunting = true;
    }
    if (stunting) {
      this.chainSec += dt;
      this.gapSec = 0;
    } else {
      this.gapSec += dt;
      if (this.gapSec > STUNT.chainGapSec) this.chainSec = 0;
    }
    return base * this.multiplier;
  }
}
