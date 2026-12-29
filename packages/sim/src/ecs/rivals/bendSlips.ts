import type { RacerTuning } from '@metro/content';
import type { RivalBrainComponent } from '../components';

/** What a rival makes of the bend ahead: times the speed they should do, no faster than a limit, and how far they drift to the outside, m. */
export interface BendForm {
  speed: number;
  limitMs: number;
  wideM: number;
}

export interface BendAhead {
  /** Where they are along the line, m. */
  atM: number;
  speedMs: number;
  /** What the line allows a little further on. */
  allowedMs: number;
  /** Another racer is close behind. */
  pressed: boolean;
}

/** Losing speed faster than this, m/s², they are still slowing down. */
const SLOWING_MS2 = 2;

/**
 * Now and then a rival gets a bend wrong (`slips` of their character): they
 * brake too late, run wide and are slow out of it. Decided once for each bend,
 * as they come up to it. The time they lose counts from when they stop
 * slowing down, or coming in too fast would win them ground.
 */
export class BendSlips {
  private readonly form: BendForm = { speed: 1, limitMs: Infinity, wideM: 0 };

  public update(r: RivalBrainComponent, bend: Readonly<BendAhead>, tuning: Readonly<RacerTuning['race']['slip']>, random: () => number, dt: number): Readonly<BendForm> {
    const { form } = this;
    const late = r.slipSec > tuning.lostSec;
    if (late) r.slipSec = Math.max(tuning.lostSec, r.slipSec - dt);
    else if (r.slipSec > 0 && r.slowestMs - bend.speedMs < SLOWING_MS2 * dt) r.slipSec = Math.max(0, r.slipSec - dt);
    if (r.slipSec > 0) {
      r.bendMs = Math.min(r.bendMs, bend.allowedMs);
      r.slowestMs = Math.min(r.slowestMs, bend.speedMs);
    }
    const brakes = bend.speedMs - bend.allowedMs > tuning.fromMs;
    if (r.slipSec === 0 && brakes && Math.abs(bend.atM - r.bendAtM) > tuning.apartM) {
      r.bendAtM = bend.atM;
      r.bendMs = bend.allowedMs;
      r.slowestMs = bend.speedMs;
      const share = r.character.race.slips * (bend.pressed ? tuning.pressedTimes : 1);
      if (share > 0 && random() < share) r.slipSec = tuning.lateSec + tuning.lostSec;
    }
    form.speed = r.slipSec > tuning.lostSec ? tuning.lateBy : 1;
    form.limitMs = r.slipSec > 0 && r.slipSec <= tuning.lostSec ? Math.max(tuning.leastMs, Math.min(r.bendMs * tuning.lostBy, r.slowestMs)) : Infinity;
    // Out to the side at once, back to the line bit by bit.
    form.wideM = tuning.wideM * Math.min(1, r.slipSec / tuning.lostSec);
    return form;
  }
}
