import { DIFFICULTY_TIERS, type DifficultyTier, MAX_PARKED_CARS, type StreetRules, TIMES_OF_DAY, type TimeOfDay } from '@metro/content';
import { difficultyLevel } from './content/difficulty';
import { PEOPLE_TUNING } from './content/peopleTuning';
import { STREET_RULES } from './content/streetRules';

/*
 * How full the streets are: a number for each time of day (street rules) times
 * one for the difficulty. Everyone who asks how many cars or walkers there are
 * asks here.
 */

export interface CurbFullness {
  /** Parked cars around the player at the most. */
  cars: number;
  /** Of the places at the curb this share is ever taken. */
  share: number;
}

export function curbFullness(time: TimeOfDay, difficulty: DifficultyTier, rules: Readonly<StreetRules['parked']> = STREET_RULES.parked): CurbFullness {
  const factor = difficultyLevel(difficulty).cars.parked;
  return { cars: Math.min(MAX_PARKED_CARS, Math.round(rules.cars[time] * factor)), share: Math.min(1, rules.share[time] * factor) };
}

/** The fullest it ever gets: so many cars are kept ready, and so many places worked out. */
export function fullestCurb(rules?: Readonly<StreetRules['parked']>): CurbFullness {
  const all = TIMES_OF_DAY.flatMap((time) => DIFFICULTY_TIERS.map((tier) => curbFullness(time, tier, rules)));
  return { cars: Math.max(...all.map((f) => f.cars)), share: Math.max(...all.map((f) => f.share)) };
}

/** Times the usual number of moving cars. */
export const movingFullness = (time: TimeOfDay, difficulty: DifficultyTier): number => STREET_RULES.moving[time] * difficultyLevel(difficulty).cars.moving;

/** The share of the city's walkers who are out, 0..1. */
export const peopleOut = (time: TimeOfDay, difficulty: DifficultyTier): number => Math.min(1, PEOPLE_TUNING.around.out[time] * difficultyLevel(difficulty).people);
