import type { CarLamps } from '@metro/content';
import type { TurnSignal } from '@metro/sim/ecs/components';
import type { BeaconState } from '../engine/lampKinds';

/** The flashing of one car's turn signals: it starts lit and goes on a moment past the turn. */
export class SignalFlasher {
  private shown: TurnSignal = 0;
  private sinceSec = 0;
  private untilSec = 0;

  /** What is lit now, given the turn the driver signals. */
  public lit(wanted: TurnSignal, nowSec: number, { flashesPerSec, holdSec }: Readonly<CarLamps['signals']>): TurnSignal {
    // The clock starts again with a new run, and goes back in a rewind.
    if (nowSec < this.sinceSec) this.shown = 0;
    if (wanted !== 0) {
      if (wanted !== this.shown) {
        this.shown = wanted;
        this.sinceSec = nowSec;
      }
      this.untilSec = nowSec + holdSec;
    } else if (this.shown !== 0 && nowSec >= this.untilSec) this.shown = 0;
    return Math.floor((nowSec - this.sinceSec) * flashesPerSec * 2 + 1e-6) % 2 === 0 ? this.shown : 0;
  }
}

export type SignalMode = 'auto' | 'manual';

/** The turn the player signals: by the wheels while automatic, else by two keys, off again after the turn. */
export class PlayerSignals {
  private dir: -1 | 0 | 1 = 0;
  private turnedSec = 0;
  /** A signal set by key: whether the wheels have been turned that way yet. */
  private turning = false;

  public get wanted(): -1 | 0 | 1 {
    return this.dir;
  }

  public reset(): void {
    this.dir = 0;
    this.turnedSec = 0;
    this.turning = false;
  }

  /** A key was pressed: signals that way, or stops if it already does. */
  public press(dir: -1 | 1): void {
    this.dir = this.dir === dir ? 0 : dir;
    this.turning = false;
  }

  /** `steerRad`: how far the front wheels are turned, positive to the left. */
  public step(mode: SignalMode, steerRad: number, speedMs: number, dt: number, cfg: Readonly<CarLamps['player']>): void {
    const deg = (Math.abs(steerRad) * 180) / Math.PI;
    const side = steerRad > 0 ? -1 : 1;
    if (mode === 'manual') {
      if (this.dir === 0) return;
      if (deg >= cfg.onDeg && side === this.dir) this.turning = true;
      else if (this.turning && (deg <= cfg.offDeg || side !== this.dir)) this.reset();
      return;
    }
    const kmh = Math.abs(speedMs) * 3.6;
    if (speedMs < 0 || kmh < cfg.minKmh || kmh > cfg.maxKmh || deg <= cfg.offDeg || (this.dir !== 0 && side !== this.dir)) {
      this.reset();
      return;
    }
    this.turnedSec = deg >= cfg.onDeg ? this.turnedSec + dt : 0;
    if (this.turnedSec >= cfg.afterSec) this.dir = side;
  }
}

/** Which half of a flashing roof bar is lit: red, blue, red, ... */
export function beaconState(nowSec: number, { flashesPerSec }: Readonly<CarLamps['beacon']>): BeaconState {
  return Math.floor(nowSec * flashesPerSec * 2) % 2 === 0 ? 1 : 2;
}
