import type { Vibration } from '@metro/content';
import { clamp } from '@metro/sim/engine/math';

/** Shakes the device for so many thousandths of a second. */
export type Shake = (ms: number) => void;

/** The browser's own way to shake the device, or null where it has none (iPhones, for one). */
export function deviceShake(): Shake | null {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return null;
  return (ms) => {
    // Browsers refuse it, with a warning each time, until the player has touched the page.
    if (navigator.userActivation?.hasBeenActive ?? true) navigator.vibrate(ms);
  };
}

/** What the player can feel in one step of the game. */
export interface Felt {
  /** How much a crash changed the speed of their car, m/s; 0 for none. */
  crashMs: number;
  nitroLit: boolean;
}

/** Turns what happens to the player's car into short pulses of the phone's motor. */
export class Haptics {
  private pauseLeft = 0;
  private lastCrash = 0;
  private nitroLit = false;

  constructor(
    private readonly rules: Readonly<Vibration>,
    private readonly shake: Shake | null = deviceShake(),
  ) {}

  public get available(): boolean {
    return this.shake !== null;
  }

  /** Once a step. With `on` false nothing is felt, but nitro lit meanwhile is not news afterwards. */
  public step(dt: number, on: boolean, { crashMs, nitroLit }: Readonly<Felt>): void {
    const lights = nitroLit && !this.nitroLit;
    this.nitroLit = nitroLit;
    this.pauseLeft = Math.max(0, this.pauseLeft - dt);
    if (this.pauseLeft === 0) this.lastCrash = 0;
    if (!on || !this.shake) return;

    const { crash, nitroMs, harder } = this.rules;
    const waits = this.pauseLeft > 0;
    if (crashMs >= crash.fromMs && (!waits || crashMs >= this.lastCrash * harder)) {
      const share = clamp((crashMs - crash.fromMs) / (crash.fullMs - crash.fromMs), 0, 1);
      this.lastCrash = crashMs;
      this.pulse(Math.round(crash.shortestMs + (crash.longestMs - crash.shortestMs) * share));
    } else if (lights && !waits && nitroMs > 0) {
      this.pulse(nitroMs);
    }
  }

  private pulse(ms: number): void {
    this.pauseLeft = this.rules.pauseSec;
    this.shake?.(ms);
  }
}
