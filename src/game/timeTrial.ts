import {
  GhostRecordDTO,
  ghostSamples,
  GhostTrackDTO,
  isRaceMission,
  LeaderboardEntryDTO,
  RunRecordingDTO,
  RunVerdictDTO,
} from '@metro/shared';
import { splitsAlong } from '@metro/sim/game/raceGates';
import type { StorageController } from '@metro/storage';
import { RunRecorder } from '../sim/runRecorder';
import type { KeyValueStore } from './services/ProgressionService';
import { RunOutbox } from './services/RunOutbox';
import type { Simulation } from '@metro/sim/sim/Simulation';

/** Which ghost a time trial races: your own best here, a leaderboard row's, or none. */
export type GhostChoice = { kind: 'personal' } | { kind: 'board'; ghostId: string } | { kind: 'none' };

/** Where the finished run stands. */
export type TimeTrialResult =
  | { phase: 'checking'; timeMs: number }
  | { phase: 'saved'; timeMs: number; rank: number; personalBest: boolean }
  | { phase: 'local'; timeMs: number; personalBest: boolean }
  /** The server could not be reached: kept here and sent when it can be. */
  | { phase: 'queued'; timeMs: number; personalBest: boolean }
  | { phase: 'refused'; timeMs: number; reason: string }
  | { phase: 'aborted'; reason: string };

export interface TimeTrialHud {
  missionId: string;
  ghost: { name: string; timeMs: number } | null;
  personalBestMs: number | null;
  result: TimeTrialResult | null;
}

/** Your best run on a mission, kept in this browser (store `replays`). */
interface PersonalBestRecord extends GhostRecordDTO {
  levelId: string;
  missionId: string;
}

export interface TimeTrialHooks {
  sim: Simulation;
  storage: StorageController;
  levelId(): string;
  /** Where a level's records are kept (`timeTrialTrack`); the level id when left out. */
  track?(levelId: string): string;
  callsign(): string;
  /** A server checks runs and keeps the leaderboards (false on a static build). */
  backend: boolean;
  /** Draws the ghost, or removes it with null. */
  showGhost(ghost: { name: string; vehicleId?: string; track: GhostTrackDTO } | null): void;
  snapCamera(): void;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** false while the browser knows it has no network (`navigator.onLine`); assumed online when left out. */
  online?: () => boolean;
  /** Where runs waiting for the server are kept; local storage when left out. */
  outboxStore?: KeyValueStore | null;
}

/** Where a ghost was and when on the mission clock, up to its own finish. */
function ghostPath(ghost: Pick<GhostRecordDTO, 'track' | 'timeMs'>): Array<{ t: number; x: number; z: number }> {
  const path = ghostSamples(ghost.track).map((s) => ({ t: s.t, x: s.position[0], z: s.position[2] }));
  // Poses are a tenth of a second apart, so the last is short of the line: carry on at the speed it had.
  const [a, b] = path.slice(-2);
  const end = ghost.timeMs / 1000;
  if (a && b && b.t > a.t && end > b.t) {
    const k = (end - b.t) / (b.t - a.t);
    path.push({ t: end, x: b.x + (b.x - a.x) * k, z: b.z + (b.z - a.z) * k });
  }
  return path;
}

const personalBestId = (levelId: string, missionId: string): string => `pb.${levelId}.${missionId}`;

/**
 * A time trial (roadmap 3.7): a race mission on your own, against a ghost.
 * Traffic, police and the AI rivals stay out of it (they would make the run
 * one the server cannot drive again), the props are put back, and the run is
 * recorded. Won, it is checked by the server for the leaderboard (or kept
 * here only, without one), and becomes your ghost if it is your best.
 */
export class TimeTrialSession {
  private recorder: RunRecorder | null = null;
  private hud: TimeTrialHud | null = null;
  /** Bumped by every start and stop, so a slow ghost download for an old trial is dropped. */
  private generation = 0;
  /** The run is won and being saved and checked. */
  private finishing = false;

  /** Runs won while the server was out of reach, sent when it is back (null on a static build). */
  public readonly outbox: RunOutbox | null;

  constructor(private readonly hooks: TimeTrialHooks) {
    this.outbox = hooks.backend ? new RunOutbox((name, run) => this.sendRun(name, run), hooks.outboxStore) : null;
  }

  public get active(): boolean {
    return this.recorder?.state === 'recording';
  }

  /** What the HUD shows: null outside a time trial. */
  public get state(): TimeTrialHud | null {
    return this.hud;
  }

  public start(missionId: string, ghost: GhostChoice = { kind: 'personal' }): boolean {
    const { sim } = this.hooks;
    const mission = sim.missions.list().find((m) => m.id === missionId);
    if (!mission || !isRaceMission(mission)) return false;
    this.stop();
    this.finishing = false;
    const generation = ++this.generation;
    sim.resetArenaProps();
    sim.startMission(missionId);
    this.setSolo(true);
    sim.missions.setRaceStandings(1, 1);
    this.hooks.snapCamera();
    const levelId = this.hooks.levelId();
    this.recorder = new RunRecorder(sim, {
      levelId,
      missionId,
      difficulty: sim.missions.difficulty,
      vehicleId: sim.vehicle.config.archetypeId,
      grip: Math.max(0.5, Math.min(1, sim.vehicle.weatherGripMultiplier)),
    });
    this.hud = { missionId, ghost: null, personalBestMs: null, result: null };
    void this.loadGhosts(generation, levelId, missionId, ghost);
    return true;
  }

  /** Leaves the time trial: the ghost goes, traffic and rivals come back. */
  public stop(): void {
    this.generation++;
    if (this.recorder) {
      this.recorder.abort('Left the time trial');
      this.recorder = null;
      this.setSolo(false);
    }
    this.hud = null;
    this.hooks.sim.missions.setReferenceSplits(null);
    this.hooks.showGhost(null);
  }

  /** Call after every fixed step. */
  public afterStep(): void {
    const rec = this.recorder;
    if (!rec || !this.hud || this.hud.result || this.finishing) return;
    // A reset gives the run up inside the step, before this.
    if (rec.state === 'recording') rec.afterStep();
    // Read again: the step may have ended the run.
    const after = rec.state as RunRecorder['state'];
    if (after === 'aborted') {
      this.hud.result = { phase: 'aborted', reason: rec.abortReason };
    } else if (after === 'finished' && rec.result) {
      this.finishing = true;
      void this.finish(this.generation, rec.result, rec.ghost.track);
    }
  }

  /** A mission chosen elsewhere (menu, next, an online race) ends the trial. */
  public missionChanged(missionId: string): void {
    if (this.hud && missionId !== this.hud.missionId) this.stop();
  }

  private setSolo(on: boolean): void {
    const { sim } = this.hooks;
    sim.agentCollisions = !on;
    sim.police.enabled = !on;
    if (on) sim.police.callOffHelicopter(sim.ecs);
    sim.rivals.enabled = !on;
    sim.roamers.enabled = !on;
    if (on) sim.roamers.sendAway(sim.ecs);
    sim.vehicle.nitroLocked = on;
    if (on) sim.vehicle.isNitroActive = false;
  }

  private async loadGhosts(generation: number, levelId: string, missionId: string, choice: GhostChoice): Promise<void> {
    const pb = await this.personalBest(levelId, missionId);
    if (generation !== this.generation || !this.hud) return;
    this.hud.personalBestMs = pb?.timeMs ?? null;
    let ghost: GhostRecordDTO | null = null;
    if (choice.kind === 'personal') ghost = pb;
    else if (choice.kind === 'board') ghost = await this.fetchGhost(choice.ghostId);
    if (generation !== this.generation || !this.hud || !ghost) return;
    this.hud.ghost = { name: ghost.name, timeMs: ghost.timeMs };
    const { missions } = this.hooks.sim;
    missions.setReferenceSplits(splitsAlong(missions.course, ghostPath(ghost)));
    this.hooks.showGhost({ name: ghost.name, vehicleId: ghost.vehicleId, track: ghost.track });
  }

  private async finish(generation: number, run: RunRecordingDTO, track: GhostTrackDTO): Promise<void> {
    const hud = this.hud!;
    const name = this.hooks.callsign();
    const previous = await this.personalBest(run.levelId, run.missionId);
    const personalBest = !previous || run.timeMs < previous.timeMs;
    if (personalBest) {
      const record: PersonalBestRecord = {
        id: personalBestId(this.trackOf(run.levelId), run.missionId),
        levelId: run.levelId,
        missionId: run.missionId,
        name,
        vehicleId: run.vehicleId,
        timeMs: run.timeMs,
        track,
        createdAt: Date.now(),
      };
      await this.hooks.storage.putRaw('replays', record).catch(() => undefined);
    }
    if (generation !== this.generation) return;
    hud.personalBestMs = personalBest ? run.timeMs : previous!.timeMs;
    if (!this.hooks.backend) {
      hud.result = { phase: 'local', timeMs: run.timeMs, personalBest };
      return;
    }
    const online = this.hooks.online?.() ?? true;
    if (online) hud.result = { phase: 'checking', timeMs: run.timeMs };
    const verdict = online ? await this.sendRun(name, run) : null;
    if (!verdict) {
      // No server to check it now: keep it for when there is.
      this.outbox?.queue(name, run);
      if (generation === this.generation) hud.result = { phase: 'queued', timeMs: run.timeMs, personalBest };
      return;
    }
    // The server answers again: anything still waiting can go too.
    if (this.outbox && this.outbox.pending > 0) void this.outbox.flush();
    if (generation !== this.generation) return;
    hud.result = verdict.ok
      ? { phase: 'saved', timeMs: verdict.timeMs, rank: verdict.rank, personalBest: verdict.personalBest }
      : { phase: 'refused', timeMs: run.timeMs, reason: verdict.reason };
  }

  private async personalBest(levelId: string, missionId: string): Promise<PersonalBestRecord | null> {
    try {
      return await this.hooks.storage.getRaw<PersonalBestRecord>('replays', personalBestId(this.trackOf(levelId), missionId));
    } catch {
      return null;
    }
  }

  private trackOf(levelId: string): string {
    return this.hooks.track?.(levelId) ?? levelId;
  }

  /** The hooks' fetch, or the browser's: called bare, as `fetch` must be (not as a method of this). */
  private get http(): (input: string, init?: RequestInit) => Promise<Response> {
    return this.hooks.fetch ?? ((input, init) => fetch(input, init));
  }

  /**
   * Sends a run for checking. Null when the server could not be reached
   * (no network, or a gateway with no server behind it), so it can be tried
   * again; any answer from the server itself is a verdict.
   */
  public async sendRun(name: string, run: RunRecordingDTO): Promise<RunVerdictDTO | null> {
    let res: Response;
    try {
      res = await this.http('/api/time-trials', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, run }),
      });
    } catch {
      return null;
    }
    if (res.status === 502 || res.status === 503 || res.status === 504) return null;
    try {
      const body = (await res.json()) as RunVerdictDTO;
      return body && typeof body.ok === 'boolean' ? body : { ok: false, reason: `Server said ${res.status}` };
    } catch {
      return { ok: false, reason: `Server said ${res.status}` };
    }
  }

  private async fetchGhost(id: string): Promise<GhostRecordDTO | null> {
    try {
      const res = await this.http(`/api/ghosts/${encodeURIComponent(id)}`);
      if (!res.ok) return null;
      return ((await res.json()) as { ghost: GhostRecordDTO | null }).ghost;
    } catch {
      return null;
    }
  }

  /** A mission's leaderboard, or null when no server can be asked. */
  public async leaderboard(missionId: string): Promise<LeaderboardEntryDTO[] | null> {
    if (!this.hooks.backend) return null;
    try {
      const res = await this.http(`/api/leaderboard/${encodeURIComponent(this.hooks.levelId())}/${encodeURIComponent(missionId)}`);
      if (!res.ok) return null;
      return ((await res.json()) as { entries: LeaderboardEntryDTO[] }).entries ?? [];
    } catch {
      return null;
    }
  }

  /** Your best time on a mission in this browser, if any. */
  public async personalBestMs(missionId: string): Promise<number | null> {
    return (await this.personalBest(this.hooks.levelId(), missionId))?.timeMs ?? null;
  }
}
