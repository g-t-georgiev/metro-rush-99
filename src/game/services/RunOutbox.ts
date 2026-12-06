import type { RunRecordingDTO, RunVerdictDTO } from '@metro/shared';
import type { KeyValueStore } from './ProgressionService';

/**
 * Time trial runs won while the server could not be reached (roadmap 6.3).
 * Each is kept in local storage with the callsign it was driven under and
 * sent for checking once the server answers again: at start-up, when the
 * browser comes back online, and after any run that did get through. A
 * verdict, either way, takes it out of the queue; only an unreachable
 * server keeps it.
 */

export const OUTBOX_STORAGE_KEY = 'metro_rush_99_outbox_v1';
/** The oldest runs give way past this many. */
export const OUTBOX_MAX_RUNS = 20;

export interface OutboxRun {
  id: string;
  name: string;
  run: RunRecordingDTO;
  queuedAt: number;
}

/** What became of a queued run once the server judged it. */
export interface OutboxReport {
  levelId: string;
  missionId: string;
  timeMs: number;
  verdict: RunVerdictDTO;
}

/** Sends one run; null when the server could not be reached (try again later). */
export type RunSender = (name: string, run: RunRecordingDTO) => Promise<RunVerdictDTO | null>;

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export class RunOutbox {
  private runs: OutboxRun[];
  private flushing: Promise<OutboxReport[]> | null = null;
  private readonly listeners = new Set<(reports: OutboxReport[]) => void>();

  constructor(
    private readonly send: RunSender,
    private readonly store: KeyValueStore | null = browserStore(),
    private readonly now: () => number = Date.now,
  ) {
    this.runs = this.load();
  }

  public get pending(): number {
    return this.runs.length;
  }

  public queue(name: string, run: RunRecordingDTO): void {
    const queuedAt = this.now();
    this.runs.push({ id: `${queuedAt}-${run.levelId}-${run.missionId}`, name, run, queuedAt });
    if (this.runs.length > OUTBOX_MAX_RUNS) this.runs.splice(0, this.runs.length - OUTBOX_MAX_RUNS);
    this.save();
  }

  /** Called with what the server made of queued runs, after each flush that sent any. */
  public onReports(listener: (reports: OutboxReport[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Sends the queue in order and stops at the first run the server cannot
   * be reached for. One flush at a time: a second call joins the running one.
   */
  public flush(): Promise<OutboxReport[]> {
    if (!this.flushing) {
      this.flushing = this.sendAll().finally(() => {
        this.flushing = null;
      });
    }
    return this.flushing;
  }

  private async sendAll(): Promise<OutboxReport[]> {
    const reports: OutboxReport[] = [];
    while (this.runs.length > 0) {
      const next = this.runs[0];
      const verdict = await this.send(next.name, next.run);
      if (!verdict) break;
      this.runs.shift();
      this.save();
      reports.push({ levelId: next.run.levelId, missionId: next.run.missionId, timeMs: next.run.timeMs, verdict });
    }
    if (reports.length > 0) for (const fn of this.listeners) fn(reports);
    return reports;
  }

  private load(): OutboxRun[] {
    try {
      const raw = this.store?.getItem(OUTBOX_STORAGE_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? parsed.filter(isOutboxRun) : [];
    } catch {
      return [];
    }
  }

  private save(): void {
    try {
      this.store?.setItem(OUTBOX_STORAGE_KEY, JSON.stringify(this.runs));
    } catch {
      // Storage full: drop the oldest run and try once more, else the queue lasts this session only.
      if (this.runs.length > 1) {
        this.runs.shift();
        try {
          this.store?.setItem(OUTBOX_STORAGE_KEY, JSON.stringify(this.runs));
        } catch {
          // keep it in memory
        }
      }
    }
  }
}

function isOutboxRun(v: unknown): v is OutboxRun {
  const o = v as Partial<OutboxRun> | null;
  return !!o && typeof o.id === 'string' && typeof o.name === 'string' && !!o.run && typeof o.run.levelId === 'string' && typeof o.run.missionId === 'string';
}
