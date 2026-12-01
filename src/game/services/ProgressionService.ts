import { getVehicleArchetype, isKnownVehicleId, VehicleArchetypeId } from '../vehicles';

export const PROGRESS_STORAGE_KEY = 'metro_rush_99_progression_v1';
const DEFAULT_VEHICLE: VehicleArchetypeId = 'kestrel_gt';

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
  private wins = 0;
  private unlockAllFlag = false;
  private vehicle: VehicleArchetypeId = DEFAULT_VEHICLE;

  constructor(private readonly store: KeyValueStore | null = browserStore()) {
    this.load();
  }

  public get missionWins(): number {
    return this.wins;
  }

  public get unlockAll(): boolean {
    return this.unlockAllFlag;
  }

  public get vehicleId(): VehicleArchetypeId {
    return this.vehicle;
  }

  public isVehicleUnlocked(id: VehicleArchetypeId): boolean {
    if (this.unlockAllFlag) return true;
    return this.wins >= getVehicleArchetype(id).unlockWinsRequired;
  }

  /** Make `id` the saved car. Returns false (and changes nothing) if it is locked. */
  public selectVehicle(id: VehicleArchetypeId): boolean {
    if (!this.isVehicleUnlocked(id)) return false;
    this.vehicle = id;
    this.save();
    return true;
  }

  public recordWin(): void {
    this.wins++;
    this.save();
  }

  public toggleUnlockAll(): void {
    this.unlockAllFlag = !this.unlockAllFlag;
    this.save();
  }

  private load(): void {
    try {
      const raw = this.store?.getItem(PROGRESS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { missionWins?: unknown; unlockAll?: unknown; vehicleId?: unknown };
        if (typeof parsed.missionWins === 'number' && Number.isFinite(parsed.missionWins)) {
          this.wins = Math.max(0, Math.floor(parsed.missionWins));
        }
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
        JSON.stringify({ missionWins: this.wins, unlockAll: this.unlockAllFlag, vehicleId: this.vehicle }),
      );
    } catch {
      // Quota or disabled storage: progression just won't persist.
    }
  }
}
