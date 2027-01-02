import { z } from 'zod';
import { ContentFormat, CONTENT_FORMATS } from './kinds';
import { DifficultyLevel } from './schemas/difficulty';
import { checkLevelReferences, Level } from './schemas/level';
import { MissionRules } from './schemas/missionRules';
import { PedestrianPrefab } from './schemas/pedestrian';
import { PoliceTuning } from './schemas/policeTuning';
import { RacerCharacter } from './schemas/racerCharacter';
import { DriverMood } from './schemas/driverMood';
import { PeopleTuning } from './schemas/peopleTuning';
import { RacerTuning } from './schemas/racerTuning';
import { SoundDefinition } from './schemas/sound';
import { StationDefinition } from './schemas/station';
import { StreetRules } from './schemas/streetRules';
import { BoostLook } from './schemas/boostLook';
import { RoadSpray } from './schemas/roadSpray';
import { SmokeLook } from './schemas/smokeLook';
import { CityStore } from './schemas/cityStore';
import { Slipstream } from './schemas/slipstream';
import { DamageHandling } from './schemas/damageHandling';
import { RaceChoices } from './schemas/raceChoices';
import { CarLamps } from './schemas/carLamps';
import { DrawDistance } from './schemas/drawDistance';
import { GateLook } from './schemas/gateLook';
import { HudTuning } from './schemas/hudTuning';
import { CatchUp } from './schemas/catchUp';
import { Mixer } from './schemas/mixer';
import { Sharpness } from './schemas/sharpness';
import { Vibration } from './schemas/vibration';
import { TouchButtons } from './schemas/touchButtons';
import { PoliceRadio } from './schemas/policeRadio';
import { ReplayRules } from './schemas/replayRules';
import { Announcer } from './schemas/announcer';
import { MessageTimes } from './schemas/messageTimes';
import { StructurePrefab } from './schemas/structure';
import { Theme } from './schemas/theme';
import { TrafficProfile } from './schemas/trafficProfile';
import { DrivingRules } from './schemas/drivingRules';
import { VehiclePrefab } from './schemas/vehicle';

/** The schema for each content format. */
export const CONTENT_SCHEMAS = {
  [ContentFormat.Vehicle]: VehiclePrefab,
  [ContentFormat.Pedestrian]: PedestrianPrefab,
  [ContentFormat.Structure]: StructurePrefab,
  [ContentFormat.Level]: Level,
  [ContentFormat.Theme]: Theme,
  [ContentFormat.Sound]: SoundDefinition,
  [ContentFormat.Station]: StationDefinition,
  [ContentFormat.TrafficProfile]: TrafficProfile,
  [ContentFormat.DrivingRules]: DrivingRules,
  [ContentFormat.PoliceTuning]: PoliceTuning,
  [ContentFormat.Difficulty]: DifficultyLevel,
  [ContentFormat.RacerTuning]: RacerTuning,
  [ContentFormat.RacerCharacter]: RacerCharacter,
  [ContentFormat.DriverMood]: DriverMood,
  [ContentFormat.PeopleTuning]: PeopleTuning,
  [ContentFormat.MissionRules]: MissionRules,
  [ContentFormat.StreetRules]: StreetRules,
  [ContentFormat.CarLamps]: CarLamps,
  [ContentFormat.MessageTimes]: MessageTimes,
  [ContentFormat.Announcer]: Announcer,
  [ContentFormat.GateLook]: GateLook,
  [ContentFormat.DrawDistance]: DrawDistance,
  [ContentFormat.HudTuning]: HudTuning,
  [ContentFormat.CatchUp]: CatchUp,
  [ContentFormat.Mixer]: Mixer,
  [ContentFormat.Sharpness]: Sharpness,
  [ContentFormat.Vibration]: Vibration,
  [ContentFormat.TouchButtons]: TouchButtons,
  [ContentFormat.ReplayRules]: ReplayRules,
  [ContentFormat.PoliceRadio]: PoliceRadio,
  [ContentFormat.BoostLook]: BoostLook,
  [ContentFormat.RoadSpray]: RoadSpray,
  [ContentFormat.SmokeLook]: SmokeLook,
  [ContentFormat.CityStore]: CityStore,
  [ContentFormat.Slipstream]: Slipstream,
  [ContentFormat.DamageHandling]: DamageHandling,
  [ContentFormat.RaceChoices]: RaceChoices,
} as const satisfies Record<ContentFormat, z.ZodType>;

/** Parsed value for each format, with defaults filled in. */
export type ContentOf<F extends ContentFormat> = z.output<(typeof CONTENT_SCHEMAS)[F]>;

export type AnyContent = { [F in ContentFormat]: ContentOf<F> }[ContentFormat];

export type ContentResult<T> = { ok: true; value: T } | { ok: false; errors: string[] };

/** `entities[3].at` style path, matching what an editor shows. */
export function formatPath(path: readonly PropertyKey[]): string {
  let out = '';
  for (const part of path) {
    if (typeof part === 'number') out += `[${part}]`;
    else out += out ? `.${String(part)}` : String(part);
  }
  return out || '(root)';
}

function issuesToErrors(source: string, issues: ReadonlyArray<{ path: readonly PropertyKey[]; message: string }>): string[] {
  return issues.map((issue) => `${source}: ${formatPath(issue.path)}: ${issue.message}`);
}

function isContentFormat(value: unknown): value is ContentFormat {
  return typeof value === 'string' && (CONTENT_FORMATS as readonly string[]).includes(value);
}

/**
 * Validates one content file. The `format` field picks the schema; when
 * `expected` is given, any other format is rejected. Every error names the
 * source and the field path, e.g. `levels/midtown.json: missions[0].start: no marker "spawn-x"`.
 */
export function parseContent<F extends ContentFormat>(raw: unknown, source: string, expected: F): ContentResult<ContentOf<F>>;
export function parseContent(raw: unknown, source: string): ContentResult<AnyContent>;
export function parseContent(raw: unknown, source: string, expected?: ContentFormat): ContentResult<AnyContent> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: [`${source}: (root): expected a JSON object`] };
  }
  const format = (raw as { format?: unknown }).format;
  if (!isContentFormat(format)) {
    return { ok: false, errors: [`${source}: format: expected one of ${CONTENT_FORMATS.join(', ')}`] };
  }
  if (expected && format !== expected) {
    return { ok: false, errors: [`${source}: format: expected "${expected}", found "${format}"`] };
  }

  const parsed = CONTENT_SCHEMAS[format].safeParse(raw);
  if (!parsed.success) return { ok: false, errors: issuesToErrors(source, parsed.error.issues) };

  if (format === ContentFormat.Level) {
    const refIssues = checkLevelReferences(parsed.data as Level);
    if (refIssues.length > 0) return { ok: false, errors: issuesToErrors(source, refIssues) };
  }
  return { ok: true, value: parsed.data as AnyContent };
}

/** Parses JSON text first, so a syntax error is reported the same way as a schema error. */
export function parseContentText(text: string, source: string): ContentResult<AnyContent> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, errors: [`${source}: (root): invalid JSON: ${(err as Error).message}`] };
  }
  return parseContent(raw, source);
}
