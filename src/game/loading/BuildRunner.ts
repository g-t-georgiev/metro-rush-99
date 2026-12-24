import type { Steps } from '@metro/sim/engine/steps';

/** Work this long at a time, then let the browser draw and handle input. */
const SLICE_MS = 10;
/** How long to leave the graphics card alone before asking it again. */
const WAIT_MS = 4;

export interface BuildCallbacks<T> {
  /** Each time it stops for a break: the part it is on and how much of the whole is done (0..1, never less than before). */
  onProgress?: (part: string, progress: number) => void;
  onDone: (result: T) => void;
  onError: (error: unknown) => void;
}

export interface BuildClock {
  now(): number;
  /** Runs `next` in a later task, after at least `ms`. */
  later(next: () => void, ms: number): void;
}

/** Timers are held back in a hidden tab and rounded up to 4 ms; messages are not. */
const browserClock: BuildClock = {
  now: () => performance.now(),
  later: (next, ms) => {
    if (ms > 0) {
      setTimeout(next, ms);
      return;
    }
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      next();
    };
    port2.postMessage(null);
  },
};

/**
 * Runs `Steps` in short slices with breaks between them. `weights` lists the
 * parts in the order they come, each with its share of the whole, so progress
 * is work done and never a timer.
 */
export class BuildRunner<T> {
  private state: 'ready' | 'running' | 'over' = 'ready';
  private progress = 0;
  private part = '';

  constructor(
    private readonly steps: Steps<T>,
    private readonly weights: Readonly<Record<string, number>>,
    private readonly callbacks: BuildCallbacks<T>,
    private readonly clock: BuildClock = browserClock,
  ) {}

  public start(): void {
    if (this.state !== 'ready') return;
    this.state = 'running';
    this.clock.later(this.slice, 0);
  }

  /** Stops it for good. What was built so far is cleaned up (the steps' own `finally`) before this returns, and no callback runs any more. */
  public cancel(): void {
    if (this.state === 'over') return;
    this.state = 'over';
    this.steps.return(undefined as never);
  }

  private readonly slice = (): void => {
    if (this.state !== 'running') return;
    const until = this.clock.now() + SLICE_MS;
    let wait = false;
    let result: { value: T } | null = null;
    try {
      do {
        const next = this.steps.next();
        if (next.done) {
          result = { value: next.value };
          break;
        }
        this.progress = Math.max(this.progress, this.share(next.value.part, next.value.done));
        this.part = next.value.part;
        wait = next.value.wait === true;
      } while (!wait && this.clock.now() < until);
    } catch (error) {
      this.state = 'over';
      this.callbacks.onError(error);
      return;
    }
    if (result) {
      this.state = 'over';
      this.callbacks.onProgress?.(this.part, 1);
      this.callbacks.onDone(result.value);
      return;
    }
    this.callbacks.onProgress?.(this.part, this.progress);
    if (this.state === 'running') this.clock.later(this.slice, wait ? WAIT_MS : 0);
  };

  private share(part: string, done: number): number {
    let before = 0;
    let all = 0;
    let found = false;
    for (const [name, weight] of Object.entries(this.weights)) {
      all += weight;
      if (name === part) {
        found = true;
        before += weight * Math.max(0, Math.min(1, done));
      } else if (!found) before += weight;
    }
    return found && all > 0 ? before / all : this.progress;
  }
}
