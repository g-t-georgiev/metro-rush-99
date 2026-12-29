import type { Level, Weather } from '@metro/content';
import { WEATHERS } from '@metro/content';
import { isRaceMission } from '@metro/shared';
import { RACE_CHOICES } from './content/raceChoices';
import type { MissionDefinition } from './missions';

/*
 * A race as the player wants it: other laps, more or fewer opponents, another
 * weather. It is driven as a mission of its own (`withSetup`), so nothing of
 * it mixes with the standard race: its best time is kept apart (`runKey`), and
 * it is no win for the garage. Time trials and online races never have one.
 */

/** Only what differs from the standard race; never empty. */
export interface RaceSetup {
  laps?: number;
  opponents?: number;
  weather?: Weather;
}

/** What can be chosen for a race; an empty list where there is nothing to choose. The standard one is always among them. */
export interface RaceOptions {
  laps: readonly number[];
  opponents: readonly number[];
  weather: readonly Weather[];
  /** The race as it is without a choice. */
  standard: Required<RaceSetup>;
}

type Rival = Pick<NonNullable<NonNullable<Level['population']>['rivals']>[number], 'speedMs' | 'class'>;

/** Where a driver comes in the line of those who may race: among those of their class, and in an open race. */
export interface RivalRank {
  /** Counted from 0 among the drivers of the same class, or of the open races. */
  own: number;
  /** Counted from 0 in an open race with more opponents than it has drivers of its own: those as fast as them come first. */
  open: number;
}

export function rivalRanks(rivals: readonly Rival[]): RivalRank[] {
  const own = rivals.map((r, i) => rivals.slice(0, i).filter((o) => o.class === r.class).length);
  const regulars = rivals.filter((r) => r.class === undefined);
  const usual = regulars.reduce((sum, r) => sum + r.speedMs, 0) / Math.max(1, regulars.length);
  const guests = rivals.filter((r) => r.class !== undefined).sort((a, b) => Math.abs(a.speedMs - usual) - Math.abs(b.speedMs - usual));
  return rivals.map((r, i) => ({ own: own[i], open: r.class === undefined ? own[i] : regulars.length + guests.indexOf(r) }));
}

const among = (offered: readonly number[], standard: number, most = Infinity): number[] => [...new Set([...offered, standard])].filter((n) => n <= most).sort((a, b) => a - b);

/** What the player can choose for a race in a city with these drivers, when the weather is `weather` anyway; null for what is no race. */
export function raceOptions(mission: MissionDefinition, rivals: readonly Rival[], weather: Weather): RaceOptions | null {
  if (!isRaceMission(mission) || mission.stage) return null;
  const { laps = 1, carClass, hasRivals } = mission;
  const usual = hasRivals ? rivals.filter((r) => r.class === carClass).length : 0;
  const most = carClass ? usual : rivals.length;
  return {
    laps: laps > 1 ? among(RACE_CHOICES.laps, laps) : [],
    opponents: usual > 0 ? among(RACE_CHOICES.opponents, usual, most) : [],
    weather: WEATHERS,
    standard: { laps, opponents: usual, weather },
  };
}

/** What of a choice differs from the standard race and is on offer; null when that is nothing. */
export function raceSetup(options: RaceOptions, wanted: RaceSetup): RaceSetup | null {
  const { laps, opponents, weather, standard } = options;
  const out: RaceSetup = {
    ...(wanted.laps !== undefined && wanted.laps !== standard.laps && laps.includes(wanted.laps) ? { laps: wanted.laps } : {}),
    ...(wanted.opponents !== undefined && wanted.opponents !== standard.opponents && opponents.includes(wanted.opponents) ? { opponents: wanted.opponents } : {}),
    ...(wanted.weather !== undefined && wanted.weather !== standard.weather && weather.includes(wanted.weather) ? { weather: wanted.weather } : {}),
  };
  return Object.keys(out).length > 0 ? out : null;
}

/** The race as chosen; a time limit goes with the laps. Its small goals are for the standard one, which this could be easier than. */
export function withSetup({ smallGoals: _, ...mission }: MissionDefinition, setup: RaceSetup): MissionDefinition {
  const { laps } = setup;
  if (laps === undefined) return { ...mission, setup };
  const scale = laps / Math.max(1, mission.laps ?? 1);
  const { timeLimitByTier: byTier } = mission;
  return {
    ...mission,
    setup,
    laps,
    timeLimitSec: Math.round(mission.timeLimitSec * scale),
    timeLimitByTier: byTier && Object.fromEntries(Object.entries(byTier).map(([tier, sec]) => [tier, Math.round(sec * scale)])),
  };
}

/** Tells one choice from another, for whatever is kept per race. */
export const setupKey = ({ laps, opponents, weather }: RaceSetup): string => [laps && `laps${laps}`, opponents && `opponents${opponents}`, weather].filter(Boolean).join('-');

/** How much grip the race's drivers and the police have left in the weather chosen for it. */
export const setupGrip = ({ setup }: Pick<MissionDefinition, 'setup'>): number => (setup?.weather ? RACE_CHOICES.weatherGrip[setup.weather] : 1);
