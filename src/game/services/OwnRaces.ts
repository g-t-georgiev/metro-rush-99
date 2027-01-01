import type { CityRoadGraph } from '@metro/sim/game/cityBake';
import { RACE_CHOICES } from '@metro/sim/game/content/raceChoices';
import type { MissionDefinition } from '@metro/sim/game/missions';
import { type OwnRace, ownRaceId, type OwnRacePlan, planOwnRace } from '@metro/sim/game/ownRace';
import type { KeyValueStore } from './ProgressionService';

export const OWN_RACES_STORAGE_KEY = 'metro_rush_99_own_races_v1';

/** A race being drawn; `id` is the saved one it will take the place of. */
export interface RaceDraft extends OwnRace {
  id: string | null;
}

export interface SavedRace extends OwnRace {
  id: string;
}

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * The races the player drew in one city, kept in this browser by the
 * city's id: when it is rebuilt they stay, and `plan` says if a corner is gone.
 * A race is known by its route, so the same one drawn again takes its place.
 */
export class OwnRaces {
  /** What was being drawn when the menu was closed. */
  public draft: RaceDraft | null = null;
  private races: readonly SavedRace[];
  private readonly plans = new Map<string, OwnRacePlan>();

  constructor(
    private readonly levelId: string,
    private readonly graph: CityRoadGraph,
    private readonly store: KeyValueStore | null = browserStore(),
  ) {
    const saved = this.load()[levelId];
    this.races = Array.isArray(saved) ? saved.filter(isOwnRace).map((race) => ({ ...race, id: ownRaceId(race) })) : [];
  }

  public list(): readonly SavedRace[] {
    return this.races;
  }

  /** Whether one more fits. */
  public get full(): boolean {
    return this.races.length >= RACE_CHOICES.own.kept;
  }

  /** The race to drive, or what is wrong with it; null for an id that is not saved. Always the same one until it is changed. */
  public plan(id: string): OwnRacePlan | null {
    let plan = this.plans.get(id);
    if (!plan) {
      const race = this.races.find((r) => r.id === id);
      if (!race) return null;
      this.plans.set(id, (plan = planOwnRace(race, this.graph)));
    }
    return plan;
  }

  public mission(id: string): MissionDefinition | null {
    return this.plan(id)?.mission ?? null;
  }

  /** Keeps a race, in the place of `draft.id` if it was one already, and returns its id. False: it lasts this session only. */
  public save({ id: was, title, stops, loop, laps }: RaceDraft): { id: string; kept: boolean } {
    const race = { title, stops, loop, laps };
    const id = ownRaceId(race);
    const saved = { ...race, id };
    const at = this.races.findIndex((r) => r.id === (was ?? id));
    const others = this.races.map((r, i) => (i === at ? saved : r)).filter((r) => r === saved || r.id !== id);
    this.races = at >= 0 ? others : [...others, saved];
    this.plans.clear();
    return { id, kept: this.write() };
  }

  public remove(id: string): void {
    this.races = this.races.filter((r) => r.id !== id);
    this.plans.delete(id);
    this.write();
  }

  private write(): boolean {
    try {
      this.store?.setItem(OWN_RACES_STORAGE_KEY, JSON.stringify({ ...this.load(), [this.levelId]: this.races.map(({ id: _, ...race }) => race) }));
      return this.store !== null;
    } catch {
      return false;
    }
  }

  private load(): Record<string, unknown> {
    try {
      const saved = JSON.parse(this.store?.getItem(OWN_RACES_STORAGE_KEY) ?? '{}') as unknown;
      return typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? (saved as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
}

function isOwnRace(v: unknown): v is OwnRace {
  const race = v as Partial<OwnRace> | null | undefined;
  return (
    !!race &&
    typeof race.title === 'string' &&
    typeof race.loop === 'boolean' &&
    Number.isInteger(race.laps) &&
    race.laps! >= 1 &&
    race.laps! <= 20 &&
    Array.isArray(race.stops) &&
    race.stops.length <= RACE_CHOICES.own.stops &&
    race.stops.every((s) => Number.isFinite(s?.x) && Number.isFinite(s?.z))
  );
}
