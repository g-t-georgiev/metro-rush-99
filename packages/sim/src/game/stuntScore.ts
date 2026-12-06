/**
 * Stunt score for the `stunt` mission kind: points for air time and for
 * drifting, a landing bonus for long jumps, and a chain multiplier that grows
 * while the stunts keep coming and drops on a crash. Pure: the sim feeds it
 * the car's state each step (MissionSystem).
 */

/** Points a second in the air, after the first moments off the ground. */
export const AIR_POINTS_PER_SEC = 150;
/** Air time below this is a bump in the road, not a jump. */
export const AIR_MIN_SEC = 0.3;
/** Landing bonus per second of air, for jumps over a second. */
export const LANDING_BONUS_PER_SEC = 100;
/** Drift points a second at 20 m/s (scaled by speed). */
export const DRIFT_POINTS_PER_SEC = 60;
/** The chain multiplier grows this much a second of stunting, up to CHAIN_MAX. */
export const CHAIN_GROWTH_PER_SEC = 0.25;
export const CHAIN_MAX = 3;
/** Seconds without a stunt before the chain ends. */
export const CHAIN_GAP_SEC = 2;
/** A hit this hard (m/s of speed change) ends the chain. */
export const CRASH_DELTA_V = 6;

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

  /** The chain multiplier now (1 .. CHAIN_MAX). */
  public get multiplier(): number {
    return Math.min(CHAIN_MAX, 1 + this.chainSec * CHAIN_GROWTH_PER_SEC);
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
      if (this.airSec > AIR_MIN_SEC) {
        base += AIR_POINTS_PER_SEC * dt;
        stunting = true;
      }
    } else if (!s.airborne) {
      if (this.airSec > 1) base += LANDING_BONUS_PER_SEC * this.airSec;
      this.airSec = 0;
    }
    if (s.drifting && !s.airborne && s.speedMs > 8) {
      base += DRIFT_POINTS_PER_SEC * (s.speedMs / 20) * dt;
      stunting = true;
    }
    if (stunting) {
      this.chainSec += dt;
      this.gapSec = 0;
    } else {
      this.gapSec += dt;
      if (this.gapSec > CHAIN_GAP_SEC) this.chainSec = 0;
    }
    return base * this.multiplier;
  }
}
