import {
  RACE_COUNTDOWN_MS,
  RACE_FINISH_GRACE_MS,
  RACE_MAX_MS,
  RACE_RESULTS_MS,
  RacePhase,
  RaceRecordDTO,
  RacerDTO,
  RaceStateDTO,
} from '@metro/shared';
import type { RaceTrack, RaceTrackLookup } from './raceTrack';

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
/** After a refused state, checkpoints do not count for this long, so a jump cannot land a car on one. */
export const QUARANTINE_MS = 3000;

interface Racer {
  peerId: string;
  name: string;
  color: [number, number, number];
  ready: boolean;
  slot: number;
  checkpointIndex: number;
  lap: number;
  finishMs: number | null;
  place: number | null;
  dnf: boolean;
  flags: number;
  /** Last accepted position and when the server got it. */
  last: { x: number; z: number; at: number } | null;
  /** Metres the car may still move before a state counts as a jump (see MOVE_BUDGET_MAX_M). */
  moveBudget: number;
  quarantineUntil: number;
}

export interface RaceRoomEvents {
  /** Something racers should see changed; send them `snapshot()`. */
  onChange?: () => void;
  /** A race ended; the record is ready to save. */
  onFinished?: (record: RaceRecordDTO) => void;
}

/**
 * One room's race, refereed by the server from the car states it relays.
 * Pure logic with an injected clock: the hub feeds it joins, leaves, ready
 * flags and positions, calls `tick` now and then, and broadcasts `snapshot()`
 * whenever `onChange` fires.
 */
export class RaceRoom {
  public phase: RacePhase = 'lobby';
  public track: RaceTrack | null = null;
  private readonly racers = new Map<string, Racer>();
  /** Server time of GO (countdown) or of the start (racing, results). */
  private startAt = 0;
  private firstFinishAt: number | null = null;
  private resultsUntil = 0;
  private finishedCount = 0;

  constructor(
    public readonly roomId: string,
    private readonly lookup: RaceTrackLookup,
    private readonly events: RaceRoomEvents = {},
  ) {}

  public get racerCount(): number {
    return this.racers.size;
  }

  public join(peerId: string, name: string, color: [number, number, number]): void {
    if (this.racers.has(peerId)) return;
    this.racers.set(peerId, {
      peerId,
      name,
      color,
      ready: false,
      // Joining a race already under way: watch it, race the next one.
      slot: this.phase === 'lobby' ? 0 : -1,
      checkpointIndex: 0,
      lap: 1,
      finishMs: null,
      place: null,
      dnf: false,
      flags: 0,
      last: null,
      moveBudget: MOVE_BUDGET_MAX_M,
      quarantineUntil: 0,
    });
    this.changed();
  }

  public leave(peerId: string, now: number): void {
    const r = this.racers.get(peerId);
    if (!r) return;
    this.racers.delete(peerId);
    if (this.phase === 'countdown' && this.starters().length === 0) this.toLobby();
    this.changed();
    this.tick(now);
  }

  /** Pick the race for the next start. Only in the lobby; clears everyone's ready flag. */
  public select(levelId: string, missionId: string): boolean {
    if (this.phase !== 'lobby') return false;
    const track = this.lookup(levelId, missionId);
    if (!track) return false;
    this.track = track;
    for (const r of this.racers.values()) r.ready = false;
    this.changed();
    return true;
  }

  /** A racer on another level than the race cannot be ready: they would drive a different city. */
  public setReady(peerId: string, ready: boolean, levelId: string, now: number): boolean {
    const r = this.racers.get(peerId);
    if (!r || this.phase !== 'lobby' || !this.track) return false;
    if (ready && levelId !== this.track.levelId) return false;
    r.ready = ready;
    this.changed();
    this.tick(now);
    return true;
  }

  /** A car state from `peerId`: judged for plausibility, then for checkpoints passed. */
  public carState(peerId: string, x: number, z: number, now: number): void {
    const r = this.racers.get(peerId);
    if (!r) return;
    const prev = r.last;
    r.last = { x, z, at: now };
    if (this.phase !== 'racing' || !this.track || r.slot < 0 || r.finishMs !== null || r.dnf) return;
    if (!prev) return;

    const dt = Math.max(0, now - prev.at) / 1000;
    const moved = Math.hypot(x - prev.x, z - prev.z);
    r.moveBudget = Math.min(MOVE_BUDGET_MAX_M, r.moveBudget + MAX_PLAUSIBLE_SPEED_MS * dt);
    if (moved > r.moveBudget) {
      r.moveBudget = MOVE_BUDGET_MAX_M;
      r.flags++;
      r.quarantineUntil = now + QUARANTINE_MS;
      this.changed();
      return;
    }
    r.moveBudget -= moved;
    if (now < r.quarantineUntil) return;

    const cp = this.track.checkpoints[r.checkpointIndex];
    if (!cp || segmentDistance(prev.x, prev.z, x, z, cp.x, cp.z) > cp.radius) return;
    r.checkpointIndex++;
    if (r.checkpointIndex >= this.track.checkpoints.length) {
      if (r.lap < this.track.laps) {
        r.lap++;
        r.checkpointIndex = 0;
      } else {
        r.finishMs = now - this.startAt;
        r.place = ++this.finishedCount;
        this.firstFinishAt ??= now;
      }
    }
    this.changed();
    this.tick(now);
  }

  /** Moves the race on by the clock: GO, cut-offs, end of results. */
  public tick(now: number): void {
    switch (this.phase) {
      case 'lobby': {
        const starters = this.starters();
        if (this.track && starters.length > 0 && starters.length === this.racers.size) {
          this.phase = 'countdown';
          this.startAt = now + RACE_COUNTDOWN_MS;
          starters.sort((a, b) => a.peerId.localeCompare(b.peerId)).forEach((r, i) => {
            r.slot = i;
            r.checkpointIndex = 0;
            r.lap = 1;
            r.finishMs = null;
            r.place = null;
            r.dnf = false;
            r.flags = 0;
            r.quarantineUntil = 0;
          });
          this.finishedCount = 0;
          this.firstFinishAt = null;
          this.changed();
        }
        return;
      }
      case 'countdown': {
        if (now >= this.startAt) {
          this.phase = 'racing';
          // Positions from the grid count from GO.
          for (const r of this.racers.values()) {
            r.last = null;
            r.moveBudget = MOVE_BUDGET_MAX_M;
          }
          this.changed();
        }
        return;
      }
      case 'racing': {
        const racing = this.starters().filter((r) => r.finishMs === null && !r.dnf);
        const cutOff =
          now - this.startAt >= RACE_MAX_MS ||
          (this.firstFinishAt !== null && now - this.firstFinishAt >= RACE_FINISH_GRACE_MS);
        if (racing.length === 0 || cutOff) this.finish(now);
        return;
      }
      case 'results': {
        if (now >= this.resultsUntil) this.toLobby();
        return;
      }
    }
  }

  public snapshot(now: number): RaceStateDTO {
    const racers: RacerDTO[] = [...this.racers.values()]
      .map(({ last: _last, quarantineUntil: _q, moveBudget: _b, ...r }) => ({ ...r }))
      .sort(byStanding);
    return {
      phase: this.phase,
      levelId: this.track?.levelId ?? null,
      missionId: this.track?.missionId ?? null,
      title: this.track?.title ?? '',
      laps: this.track?.laps ?? 1,
      checkpointCount: this.track?.checkpoints.length ?? 0,
      startsInMs: this.phase === 'countdown' ? Math.max(0, this.startAt - now) : 0,
      elapsedMs: this.phase === 'racing' || this.phase === 'results' ? Math.max(0, now - this.startAt) : 0,
      lobbyInMs: this.phase === 'results' ? Math.max(0, this.resultsUntil - now) : 0,
      racers,
    };
  }

  private starters(): Racer[] {
    return [...this.racers.values()].filter((r) => (this.phase === 'lobby' ? r.ready : r.slot >= 0));
  }

  private finish(now: number): void {
    for (const r of this.starters()) if (r.finishMs === null) r.dnf = true;
    this.phase = 'results';
    this.resultsUntil = now + RACE_RESULTS_MS;
    this.changed();
    const track = this.track;
    // Everyone left mid-race: nothing to record.
    if (!track || this.starters().length === 0) return;
    const results = this.starters()
      .sort(byStanding)
      .map((r) => ({ peerId: r.peerId, name: r.name, place: r.place, timeMs: r.finishMs, dnf: r.dnf, flags: r.flags }));
    this.events.onFinished?.({
      id: `race_${this.roomId}_${this.startAt}`,
      roomId: this.roomId,
      levelId: track.levelId,
      missionId: track.missionId,
      title: track.title,
      startedAt: this.startAt,
      finishedAt: now,
      results,
      createdAt: now,
    });
  }

  private toLobby(): void {
    this.phase = 'lobby';
    for (const r of this.racers.values()) {
      r.ready = false;
      r.slot = 0;
    }
    this.changed();
  }

  private changed(): void {
    this.events.onChange?.();
  }
}

/** Finished first by place, then racing by progress, then out, then watching. */
function byStanding(a: Pick<RacerDTO, 'place' | 'lap' | 'checkpointIndex' | 'dnf' | 'slot' | 'name'>, b: typeof a): number {
  const rank = (r: typeof a) => (r.slot < 0 ? 3 : r.place !== null ? 0 : r.dnf ? 2 : 1);
  return (
    rank(a) - rank(b) ||
    (a.place ?? 0) - (b.place ?? 0) ||
    b.lap - a.lap ||
    b.checkpointIndex - a.checkpointIndex ||
    a.name.localeCompare(b.name)
  );
}

/** Distance from point (px, pz) to the segment a-b: a fast car can pass a checkpoint between two states. */
function segmentDistance(ax: number, az: number, bx: number, bz: number, px: number, pz: number): number {
  const vx = bx - ax;
  const vz = bz - az;
  const len2 = vx * vx + vz * vz;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / len2)) : 0;
  return Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
}
