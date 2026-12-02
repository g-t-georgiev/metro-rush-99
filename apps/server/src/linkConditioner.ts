import type { NetConditions } from '@metro/shared';

export const NO_CONDITIONS: NetConditions = { latencyMs: 0, jitterMs: 0, loss: 0 };

/** Named network profiles for `bun run dev:mp --net <name>`. Latency is round trip. */
export const NET_PROFILES: Readonly<Record<string, NetConditions>> = {
  lan: NO_CONDITIONS,
  good: { latencyMs: 40, jitterMs: 6, loss: 0 },
  wifi: { latencyMs: 80, jitterMs: 25, loss: 0.01 },
  mobile: { latencyMs: 160, jitterMs: 50, loss: 0.03 },
  bad: { latencyMs: 300, jitterMs: 120, loss: 0.1 },
};

export function isConditioned(c: NetConditions): boolean {
  return c.latencyMs > 0 || c.jitterMs > 0 || c.loss > 0;
}

/** Clamps to sane ranges: no negative delays, loss within 0..0.95 so something still gets through. */
export function clampConditions(c: Partial<NetConditions>): NetConditions {
  const num = (v: unknown, lo: number, hi: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0;
  return {
    latencyMs: num(c.latencyMs, 0, 5000),
    jitterMs: num(c.jitterMs, 0, 5000),
    loss: num(c.loss, 0, 0.95),
  };
}

export interface LinkConditionerDeps {
  /** 0..1, `Math.random` by default; tests pass a seeded one. */
  random?: () => number;
  now?: () => number;
  schedule?: (fn: () => void, delayMs: number) => void;
}

/**
 * One direction of one link: delays every message by half the round-trip
 * latency plus jitter, and drops unreliable ones at the loss rate. Reliable
 * messages keep their order (the link is a WebSocket, so TCP); unreliable ones
 * may overtake each other, as datagrams do. With no conditions, messages go
 * through at once, in the same call.
 */
export class LinkConditioner {
  private readonly random: () => number;
  private readonly now: () => number;
  private readonly schedule: (fn: () => void, delayMs: number) => void;
  /** When the last reliable message is due; the next one never arrives before it. */
  private lastReliableAt = 0;
  public dropped = 0;

  constructor(
    public readonly conditions: NetConditions,
    deps: LinkConditionerDeps = {},
  ) {
    this.random = deps.random ?? Math.random;
    this.now = deps.now ?? Date.now;
    this.schedule = deps.schedule ?? ((fn, ms) => void setTimeout(fn, ms));
  }

  /** One-way delay for the next message, in milliseconds. */
  public sampleDelay(): number {
    const { latencyMs, jitterMs } = this.conditions;
    return Math.max(0, latencyMs / 2 + (this.random() - 0.5) * jitterMs);
  }

  public deliver(reliable: boolean, fn: () => void): void {
    if (!isConditioned(this.conditions)) {
      fn();
      return;
    }
    if (!reliable && this.random() < this.conditions.loss) {
      this.dropped++;
      return;
    }
    const now = this.now();
    let at = now + this.sampleDelay();
    if (reliable) {
      at = Math.max(at, this.lastReliableAt);
      this.lastReliableAt = at;
    }
    this.schedule(fn, at - now);
  }
}
