import type { Level, Weather } from '@metro/content';
import { WEATHERS } from '@metro/content';
import { isRaceMission } from '@metro/shared';
import { RACE_CHOICES } from './content/raceChoices';
import { stepOf } from './mission/blocks';
import type { MissionDefinition } from './missions';

/*
 * A race as the player wants it: other laps, more or fewer opponents, another
 * weather. It is driven as a mission of its own (`withSetup`), so nothing of
 * it mixes with the standard race: its best time is kept apart (`runKey`), and
 * it is no win for the garage. Time trials and online races never have one.
 *
 * Practice is one of these choices: the race alone, to learn the way. Nothing
 * ends it before the finish, no time limit, wreck or arrest.
 */

/** Only what differs from the standard race; never empty. */
export interface RaceSetup {
  laps?: number;
  opponents?: number;
  weather?: Weather;
  /** Alone, with nothing to lose. Opponents chosen besides are for the race after it. */
  practice?: true;
}

/** What can be chosen for a race; an empty list where there is nothing to choose. The standard one is always among them. */
export interface RaceOptions {
  laps: readonly number[];
  opponents: readonly number[];
  weather: readonly Weather[];
  /** The race as it is without a choice. */
  standard: Required<Omit<RaceSetup, 'practice'>>;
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

/** Practice for a race as chosen, or for the standard one. */
export const practiceFor = (setup: RaceSetup | null): RaceSetup => ({ ...setup, practice: true });

/** The race that a practice was for; null for the standard one. */
export function raceAfter({ practice: _, ...setup }: RaceSetup): RaceSetup | null {
  return Object.keys(setup).length > 0 ? setup : null;
}

/** The race as chosen. Its small goals are for the standard one, which this could be easier than. */
export function withSetup({ smallGoals: _, ...standard }: MissionDefinition, setup: RaceSetup): MissionDefinition {
  const mission = { ...withLaps(standard, setup.laps), setup };
  return setup.practice ? practised(mission) : mission;
}

/** The same course with nobody to race and no way to lose; who else is in the streets is in the race choices. */
function practised({ timeLimitByTier: _, bonusSec: __, ...race }: MissionDefinition): MissionDefinition {
  const mission = { ...race, hasRivals: false, timeLimitSec: 0 };
  const step = stepOf(mission);
  if (!step) return mission;
  const { police, traffic } = RACE_CHOICES.practice;
  const scene = { ...step.scene, ...(police ? {} : { police: 'off' as const }), ...(traffic ? {} : { traffic: 'off' as const }) };
  return { ...mission, blocks: { ...step, limits: [], scene } };
}

/** With other laps; a time limit goes with them. */
function withLaps(mission: MissionDefinition, laps: number | undefined): MissionDefinition {
  if (laps === undefined) return mission;
  const scale = laps / Math.max(1, mission.laps ?? 1);
  const { timeLimitByTier: byTier } = mission;
  return {
    ...mission,
    laps,
    timeLimitSec: Math.round(mission.timeLimitSec * scale),
    timeLimitByTier: byTier && Object.fromEntries(Object.entries(byTier).map(([tier, sec]) => [tier, Math.round(sec * scale)])),
  };
}

/** Tells one choice from another, for whatever is kept per race. */
export const setupKey = ({ laps, opponents, weather, practice }: RaceSetup): string =>
  [laps && `laps${laps}`, !practice && opponents && `opponents${opponents}`, weather, practice && 'practice'].filter(Boolean).join('-');

/** How much grip the race's drivers and the police have left in the weather chosen for it. */
export const setupGrip = ({ setup }: Pick<MissionDefinition, 'setup'>): number => (setup?.weather ? RACE_CHOICES.weatherGrip[setup.weather] : 1);
