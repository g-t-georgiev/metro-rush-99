import type { BestRuns, TimedRun } from '@metro/sim/game/mission/gateRun';
import type { KeyValueStore } from './ProgressionService';

export const BEST_RUNS_STORAGE_KEY = 'metro_rush_99_best_runs_v1';

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Your fastest finished run of each event, with its time at every gate, kept
 * in this browser as the time to beat. `track` is the layout it was driven on
 * (`timeTrialTrack`): a rebuilt city starts afresh.
 */
export class BestRunStore implements BestRuns {
  constructor(
    private readonly track: () => string,
    private readonly store: KeyValueStore | null = browserStore(),
  ) {}

  public recall(id: string): TimedRun | null {
    const run = this.load()[this.key(id)];
    return isRun(run) ? { ...run, id } : null;
  }

  public keep({ id, timeSec, splits, order }: TimedRun): void {
    try {
      // Thousandths are plenty, and keep the record small.
      const round = (sec: number) => Math.round(sec * 1000) / 1000;
      this.store?.setItem(BEST_RUNS_STORAGE_KEY, JSON.stringify({ ...this.load(), [this.key(id)]: { timeSec: round(timeSec), splits: splits.map(round), ...(order ? { order } : {}) } }));
    } catch {
      // Storage full or off: it lasts this session only.
    }
  }

  private key(id: string): string {
    return `${this.track()}/${id}`;
  }

  private load(): Record<string, unknown> {
    try {
      const saved = JSON.parse(this.store?.getItem(BEST_RUNS_STORAGE_KEY) ?? '{}') as unknown;
      return typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? (saved as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
}

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

function isRun(v: unknown): v is Omit<TimedRun, 'id'> {
  const run = v as Partial<TimedRun> | null | undefined;
  return !!run && isTime(run.timeSec) && Array.isArray(run.splits) && run.splits.every(isTime) && (run.order === undefined || (Array.isArray(run.order) && run.order.every((gate) => Number.isInteger(gate) && gate >= 0)));
}
