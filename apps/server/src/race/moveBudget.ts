/** No car goes faster than this (400 km/h); a jump between two states that needs more is not driving. */
export const MAX_PLAUSIBLE_SPEED_MS = 110;
/**
 * Distance a car may cover is a budget that refills at top speed, up to one
 * second's worth plus this slack. States that arrive in a burst (a stalled
 * client catching up) spend it without being refused; a jump of hundreds of
 * metres cannot.
 */
const MOVE_SLACK_M = 20;
const MOVE_BUDGET_MAX_M = MAX_PLAUSIBLE_SPEED_MS * 1 + MOVE_SLACK_M;

/** Metres a car may still move before a state counts as a jump. */
export class MoveBudget {
  private leftM = MOVE_BUDGET_MAX_M;

  public refill(): void {
    this.leftM = MOVE_BUDGET_MAX_M;
  }

  /** Takes `movedM` off it, `dtSec` after the last time; false for a jump, after which it is full again. */
  public spend(movedM: number, dtSec: number): boolean {
    this.leftM = Math.min(MOVE_BUDGET_MAX_M, this.leftM + MAX_PLAUSIBLE_SPEED_MS * dtSec);
    if (movedM > this.leftM) {
      this.refill();
      return false;
    }
    this.leftM -= movedM;
    return true;
  }
}
