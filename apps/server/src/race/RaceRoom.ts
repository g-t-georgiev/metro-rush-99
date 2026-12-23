import {
  isRaceMission,
  PURSUIT_BUST_MS,
  PURSUIT_BUST_RANGE_M,
  PURSUIT_BUST_SPEED_MS,
  PURSUIT_HEAD_START_MS,
  PURSUIT_TIME_MS,
  RACE_COUNTDOWN_MS,
  RACE_FINISH_GRACE_MS,
  RACE_MAX_MS,
  RACE_RESULTS_MS,
  RaceMode,
  RacePhase,
  RaceRecordDTO,
  RacerDTO,
  RacerRole,
  RaceStateDTO,
} from '@metro/shared';
import { advanceGates, forgetApproach, GateProgress, newGateProgress, RaceCourse, raceCourse, resetGateProgress } from '@metro/sim/game/raceGates';
import { vehicleFitsClass } from '@metro/sim/game/vehicles';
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
  /** Gates passed, by the rules the clients' own missions use; its clock is milliseconds since GO. */
  gates: GateProgress;
  finishMs: number | null;
  place: number | null;
  dnf: boolean;
  flags: number;
  /** Last accepted position and when the server got it. */
  last: { x: number; z: number; at: number } | null;
  /** Metres the car may still move before a state counts as a jump (see MOVE_BUDGET_MAX_M). */
  moveBudget: number;
  quarantineUntil: number;
  role: RacerRole;
  /** Ground speed from the accepted positions, smoothed over about a quarter second. */
  speedMs: number;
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
  public mode: RaceMode = 'race';
  public track: RaceTrack | null = null;
  private course: RaceCourse | null = null;
  private readonly racers = new Map<string, Racer>();
  /** Server time of GO (countdown) or of the start (racing, results). */
  private startAt = 0;
  private firstFinishAt: number | null = null;
  private resultsUntil = 0;
  /** Cops and robbers played in this room, to take turns being the robber. */
  private pursuits = 0;
  private bustMs = 0;
  /** The bust meter as last sent, in steps of 0.05. */
  private bust = 0;
  private judgedAt = 0;
  private copsReleased = false;
  private outcome: 'escaped' | 'busted' | null = null;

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
      gates: newGateProgress(),
      finishMs: null,
      place: null,
      dnf: false,
      flags: 0,
      last: null,
      moveBudget: MOVE_BUDGET_MAX_M,
      quarantineUntil: 0,
      role: 'racer',
      speedMs: 0,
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

  /**
   * Pick the race for the next start. Only in the lobby; clears everyone's
   * ready flag. A race needs a mission with checkpoints; cops and robbers
   * only uses the mission's start.
   */
  public select(levelId: string, missionId: string, mode: RaceMode = 'race'): boolean {
    if (this.phase !== 'lobby') return false;
    const track = this.lookup(levelId, missionId);
    if (!track || (mode === 'race' && !isRaceMission(track))) return false;
    this.track = track;
    this.course = track.course ?? raceCourse(track);
    this.mode = mode;
    for (const r of this.racers.values()) r.ready = false;
    this.changed();
    return true;
  }

  /**
   * A racer on another level than the race cannot be ready: they would drive
   * a different city. Nor can one in a car of another class, in a class race.
   */
  public setReady(peerId: string, ready: boolean, levelId: string, now: number, vehicleId?: string): boolean {
    const r = this.racers.get(peerId);
    if (!r || this.phase !== 'lobby' || !this.track) return false;
    if (ready && levelId !== this.track.levelId) return false;
    if (ready && this.mode === 'race' && !vehicleFitsClass(vehicleId ?? '', this.track.carClass)) return false;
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
    if (this.phase !== 'racing' || !this.course || r.slot < 0 || r.finishMs !== null || r.dnf) return;
    if (!prev) return;

    const dt = Math.max(0, now - prev.at) / 1000;
    const moved = Math.hypot(x - prev.x, z - prev.z);
    r.moveBudget = Math.min(MOVE_BUDGET_MAX_M, r.moveBudget + MAX_PLAUSIBLE_SPEED_MS * dt);
    if (moved > r.moveBudget) {
      r.moveBudget = MOVE_BUDGET_MAX_M;
      r.flags++;
      r.quarantineUntil = now + QUARANTINE_MS;
      this.changed();
      // A robber who jumps away (a reset to the start, a cheat) has given up the chase.
      if (this.mode === 'pursuit' && r.role === 'robber') this.endPursuit(now, 'busted');
      return;
    }
    r.moveBudget -= moved;
    if (dt > 0) {
      // States come in bursts and gaps; a long gap says nothing about the speed before it.
      r.speedMs = dt > 0.5 ? moved / dt : r.speedMs + (moved / dt - r.speedMs) * Math.min(1, dt / 0.25);
    }
    if (this.mode === 'pursuit') return;
    if (now < r.quarantineUntil) {
      forgetApproach(r.gates);
      return;
    }

    const passed = advanceGates(this.course, r.gates, prev.x, prev.z, x, z, prev.at - this.startAt, now - this.startAt);
    if (passed === 0) return;
    if (r.gates.finished) {
      r.finishMs = Math.round(r.gates.lastGateTime);
      this.firstFinishAt = Math.min(this.firstFinishAt ?? Infinity, this.startAt + r.finishMs);
      this.placeFinishers();
    }
    this.changed();
    this.tick(now);
  }

  /** By when each crossed the line, not by whose state got here first. */
  private placeFinishers(): void {
    const done = this.starters().filter((r) => r.finishMs !== null);
    done.sort((a, b) => a.gates.lastGateTime - b.gates.lastGateTime);
    done.forEach((r, i) => (r.place = i + 1));
  }

  /** Moves the race on by the clock: GO, cut-offs, end of results. */
  public tick(now: number): void {
    switch (this.phase) {
      case 'lobby': {
        const starters = this.starters();
        const enough = this.mode === 'pursuit' ? starters.length >= 2 : starters.length > 0;
        if (this.track && enough && starters.length === this.racers.size) {
          this.phase = 'countdown';
          this.startAt = now + RACE_COUNTDOWN_MS;
          starters.sort((a, b) => a.peerId.localeCompare(b.peerId));
          // Cops and robbers: everyone takes a turn as the robber, who starts on pole.
          if (this.mode === 'pursuit') {
            const robber = starters.splice(this.pursuits++ % starters.length, 1)[0];
            starters.unshift(robber);
          }
          starters.forEach((r, i) => {
            r.role = this.mode === 'race' ? 'racer' : i === 0 ? 'robber' : 'cop';
            r.speedMs = 0;
            r.slot = i;
            resetGateProgress(r.gates);
            r.finishMs = null;
            r.place = null;
            r.dnf = false;
            r.flags = 0;
            r.quarantineUntil = 0;
          });
          this.firstFinishAt = null;
          this.bustMs = 0;
          this.bust = 0;
          this.copsReleased = false;
          this.outcome = null;
          this.changed();
        }
        return;
      }
      case 'countdown': {
        if (now >= this.startAt) {
          this.phase = 'racing';
          this.judgedAt = now;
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
        if (this.mode === 'pursuit') {
          this.judgePursuit(now);
          return;
        }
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
      .sort(byStanding)
      .map(({ last: _last, quarantineUntil: _q, moveBudget: _b, speedMs: _s, gates, ...r }) => ({ ...r, checkpointIndex: gates.checkpointIndex, lap: gates.lap }));
    const pursuit = this.mode === 'pursuit';
    return {
      phase: this.phase,
      mode: this.mode,
      bust: pursuit ? this.bust : 0,
      copsInMs: !pursuit
        ? 0
        : this.phase === 'countdown'
          ? PURSUIT_HEAD_START_MS
          : this.phase === 'racing' && !this.copsReleased
            ? Math.max(0, this.startAt + PURSUIT_HEAD_START_MS - now)
            : 0,
      outcome: pursuit ? this.outcome : null,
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
      .map((r) => ({
        peerId: r.peerId,
        name: r.name,
        role: r.role,
        place: r.place,
        timeMs: r.finishMs,
        dnf: r.dnf,
        flags: r.flags,
      }));
    this.events.onFinished?.({
      id: `race_${this.roomId}_${this.startAt}`,
      mode: this.mode,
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

  /**
   * Cops and robbers, every tick of the race: lets the cops go after their
   * head start, fills or empties the bust meter, and ends the game on a bust,
   * at the time limit, or when one side has left.
   */
  private judgePursuit(now: number): void {
    const dt = Math.max(0, now - this.judgedAt);
    this.judgedAt = now;
    const players = this.starters();
    const robber = players.find((r) => r.role === 'robber');
    const cops = players.filter((r) => r.role === 'cop');
    if (!robber) return this.endPursuit(now, 'busted');
    if (cops.length === 0) return this.endPursuit(now, 'escaped');
    if (!this.copsReleased) {
      if (now - this.startAt < PURSUIT_HEAD_START_MS) return;
      this.copsReleased = true;
      this.changed();
    }
    const at = robber.last;
    const pressed =
      at !== null &&
      now >= robber.quarantineUntil &&
      robber.speedMs < PURSUIT_BUST_SPEED_MS &&
      cops.some(
        (c) => c.last !== null && now >= c.quarantineUntil && Math.hypot(c.last.x - at.x, c.last.z - at.z) <= PURSUIT_BUST_RANGE_M,
      );
    this.bustMs = Math.max(0, Math.min(PURSUIT_BUST_MS, this.bustMs + (pressed ? dt : -dt)));
    const bust = Math.round((this.bustMs / PURSUIT_BUST_MS) * 20) / 20;
    if (bust !== this.bust) {
      this.bust = bust;
      this.changed();
    }
    if (this.bustMs >= PURSUIT_BUST_MS) this.endPursuit(now, 'busted');
    else if (now - this.startAt >= PURSUIT_TIME_MS) this.endPursuit(now, 'escaped');
  }

  /** The winning side all take first place, the other side second. */
  private endPursuit(now: number, outcome: 'escaped' | 'busted'): void {
    this.outcome = outcome;
    const winner: RacerRole = outcome === 'escaped' ? 'robber' : 'cop';
    for (const r of this.starters()) {
      r.finishMs = now - this.startAt;
      r.place = r.role === winner ? 1 : 2;
    }
    this.finish(now);
  }

  private toLobby(): void {
    this.phase = 'lobby';
    for (const r of this.racers.values()) {
      r.ready = false;
      r.slot = 0;
      r.role = 'racer';
    }
    this.changed();
  }

  private changed(): void {
    this.events.onChange?.();
  }
}

/** Finished first by place, then racing by gates passed and who passed the last one first, then out, then watching. */
function byStanding(a: Racer, b: Racer): number {
  const rank = (r: Racer) => (r.slot < 0 ? 3 : r.place !== null ? 0 : r.dnf ? 2 : 1);
  return (
    rank(a) - rank(b) ||
    (a.place ?? 0) - (b.place ?? 0) ||
    b.gates.lap - a.gates.lap ||
    b.gates.checkpointIndex - a.gates.checkpointIndex ||
    a.gates.lastGateTime - b.gates.lastGateTime ||
    a.slot - b.slot ||
    a.name.localeCompare(b.name)
  );
}
