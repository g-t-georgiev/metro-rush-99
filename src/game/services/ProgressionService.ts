import type { SmallGoalType } from '@metro/content';
import { getLevel, listLevels } from '@metro/sim/game/content/levels';
import { type MissionDefinition, MissionKind, missionsFromLevel } from '@metro/sim/game/missions';
import { DEFAULT_VEHICLE_ID, getVehicleArchetype, isKnownVehicleId, VehicleArchetypeId } from '@metro/sim/game/vehicles';

export const PROGRESS_STORAGE_KEY = 'metro_rush_99_progression_v1';
const DEFAULT_VEHICLE: VehicleArchetypeId = DEFAULT_VEHICLE_ID;

/** Only races count toward unlocks: a Rampage or a cruise has no one to beat. */
const WIN_KINDS: ReadonlySet<MissionKind> = new Set<MissionKind>(['blitz', 'checkpoint', 'circuit', 'delivery', 'escape', 'hide', 'stunt', 'tail', 'steps']);
/** The most wins anyone can earn: one per winnable mission in every city, downloaded ones included. */
function maxWins(): number {
  return listLevels()
    .flatMap((l) => missionsFromLevel(getLevel(l.id)))
    .filter((m) => WIN_KINDS.has(m.kind)).length;
}

/** The subset of the Web Storage API this service needs (localStorage in the browser). */
export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage disabled (private mode, sandboxed iframe)
  }
}

/**
 * Garage progression: race wins, the unlock-all toggle and the chosen car,
 * persisted between sessions. Knows nothing about rendering or physics.
 */
export class ProgressionService {
  /** Race missions won at least once. Replaying the same race never counts twice. */
  private readonly wonMissions = new Set<string>();
  /** Steps finished in missions of several that are not won yet. One record per mission, whatever the difficulty. */
  private readonly doneSteps = new Map<string, Set<string>>();
  /** Small goals reached in a win, by event. */
  private readonly smallGoals = new Map<string, Set<string>>();
  /** Win count from saves made before wins were tracked per mission; kept so no one loses a car. */
  private legacyWins = 0;
  private unlockAllFlag = false;
  private vehicle: VehicleArchetypeId = DEFAULT_VEHICLE;

  constructor(private readonly store: KeyValueStore | null = browserStore()) {
    this.load();
  }

  /** Distinct races won (or the old save's count, if that is higher). */
  public get missionWins(): number {
    return Math.max(this.legacyWins, this.wonMissions.size);
  }

  public get unlockAll(): boolean {
    return this.unlockAllFlag;
  }

  public get vehicleId(): VehicleArchetypeId {
    return this.vehicle;
  }

  public isVehicleUnlocked(id: VehicleArchetypeId): boolean {
    if (this.unlockAllFlag) return true;
    return this.missionWins >= getVehicleArchetype(id).unlockWinsRequired;
  }

  /** Make `id` the saved car. Returns false (and changes nothing) if it is locked. */
  public selectVehicle(id: VehicleArchetypeId): boolean {
    if (!this.isVehicleUnlocked(id)) return false;
    this.vehicle = id;
    this.save();
    return true;
  }

  /**
   * Record a won mission. Returns true if it raised the win count: the first
   * win of each race does, while replays and non-race modes (Rampage, Cruise) don't.
   */
  public recordWin(missionId: string, kind: MissionKind): boolean {
    if (!WIN_KINDS.has(kind) || this.wonMissions.has(missionId)) return false;
    const before = this.missionWins;
    this.wonMissions.add(missionId);
    this.save();
    return this.missionWins > before;
  }

  /** Keeps a finished step, so that the mission goes on from the next one another day. */
  public recordStep(missionId: string, stepId: string): void {
    const done = this.doneSteps.get(missionId) ?? new Set<string>();
    this.doneSteps.set(missionId, done.add(stepId));
    this.save();
  }

  public isStepDone(missionId: string, stepId: string): boolean {
    return this.doneSteps.get(missionId)?.has(stepId) ?? false;
  }

  /** The first step of a mission that is still to do; null when it has none or all are done. */
  public nextStep({ id, stages }: Pick<MissionDefinition, 'id' | 'stages'>): string | null {
    return stages?.find((s) => !this.isStepDone(id, s.stage!.id))?.stage?.id ?? null;
  }

  /** The mission begins at its first step again: it is won, or the player wants to. */
  public forgetSteps(missionId: string): void {
    if (this.doneSteps.delete(missionId)) this.save();
  }

  /** Keeps the small goals reached in a win; how many of them are new. */
  public recordSmallGoals(missionId: string, types: readonly SmallGoalType[]): number {
    const done = this.smallGoals.get(missionId) ?? new Set<string>();
    const before = done.size;
    for (const type of types) done.add(type);
    if (done.size > before) {
      this.smallGoals.set(missionId, done);
      this.save();
    }
    return done.size - before;
  }

  public isSmallGoalDone(missionId: string, type: SmallGoalType): boolean {
    return this.smallGoals.get(missionId)?.has(type) ?? false;
  }

  public toggleUnlockAll(): void {
    this.unlockAllFlag = !this.unlockAllFlag;
    this.save();
  }

  private load(): void {
    try {
      const raw = this.store?.getItem(PROGRESS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          missionWins?: unknown;
          legacyWins?: unknown;
          wonMissions?: unknown;
          steps?: unknown;
          smallGoals?: unknown;
          unlockAll?: unknown;
          vehicleId?: unknown;
        };
        if (Array.isArray(parsed.wonMissions)) {
          for (const id of parsed.wonMissions) if (typeof id === 'string') this.wonMissions.add(id);
          this.legacyWins = toWinCount(parsed.legacyWins);
        } else {
          // A save from before per-mission tracking: honour its count, capped at the races there are.
          this.legacyWins = toWinCount(parsed.missionWins);
        }
        readSets(parsed.steps, this.doneSteps);
        readSets(parsed.smallGoals, this.smallGoals);
        if (typeof parsed.unlockAll === 'boolean') this.unlockAllFlag = parsed.unlockAll;
        if (typeof parsed.vehicleId === 'string' && isKnownVehicleId(parsed.vehicleId)) {
          this.vehicle = parsed.vehicleId;
        }
      }
    } catch {
      // Corrupt save: keep the defaults.
    }
    // A saved car that is no longer unlocked (e.g. unlock-all switched off) falls back to the default.
    if (!this.isVehicleUnlocked(this.vehicle)) this.vehicle = DEFAULT_VEHICLE;
  }

  private save(): void {
    try {
      this.store?.setItem(
        PROGRESS_STORAGE_KEY,
        JSON.stringify({
          missionWins: this.missionWins,
          legacyWins: this.legacyWins,
          wonMissions: [...this.wonMissions],
          ...(this.doneSteps.size > 0 ? { steps: writeSets(this.doneSteps) } : {}),
          ...(this.smallGoals.size > 0 ? { smallGoals: writeSets(this.smallGoals) } : {}),
          unlockAll: this.unlockAllFlag,
          vehicleId: this.vehicle,
        }),
      );
    } catch {
      // Quota or disabled storage: progression just won't persist.
    }
  }
}

/** What is kept by mission, as saved: a list of ids for each. */
const writeSets = (sets: ReadonlyMap<string, ReadonlySet<string>>): Record<string, string[]> => Object.fromEntries([...sets].map(([mission, ids]) => [mission, [...ids]]));

function readSets(saved: unknown, into: Map<string, Set<string>>): void {
  if (typeof saved !== 'object' || saved === null) return;
  for (const [mission, ids] of Object.entries(saved)) {
    if (Array.isArray(ids)) into.set(mission, new Set(ids.filter((id) => typeof id === 'string')));
  }
}

function toWinCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(maxWins(), Math.max(0, Math.floor(value)));
}
