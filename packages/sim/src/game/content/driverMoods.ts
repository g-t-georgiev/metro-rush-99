import { ContentFormat, type DifficultyLevel, type DriverMood, type Rng, type TrafficProfile } from '@metro/content';
import { GAME_CONTENT } from './catalog';

type MakeWay = DifficultyLevel['makeWay'];

/** How drivers in ordinary traffic can feel (`content/catalog/moods/`). */
export const DRIVER_MOODS: readonly DriverMood[] = GAME_CONTENT.all(ContentFormat.DriverMood);

export function driverMood(id: string): DriverMood {
  const mood = GAME_CONTENT.get(ContentFormat.DriverMood, id);
  if (!mood) throw new Error(`No driver mood "${id}" in content/catalog/moods/`);
  return mood;
}

/** The one that changes nothing. */
export const USUAL_MOOD: DriverMood = driverMood('usual');

/** Moods for `count` drivers in a random order, each as often as its share says. */
export function dealMoods(count: number, rng: Rng, moods: readonly DriverMood[] = DRIVER_MOODS): DriverMood[] {
  const total = moods.reduce((sum, m) => sum + m.share, 0);
  const dealt: DriverMood[] = [];
  let upTo = 0;
  for (const mood of moods) {
    upTo += mood.share;
    while (dealt.length < Math.round((count * upTo) / total)) dealt.push(mood);
  }
  for (let i = dealt.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [dealt[i], dealt[j]] = [dealt[j], dealt[i]];
  }
  return dealt;
}

const attention = new WeakMap<DriverMood, WeakMap<MakeWay, MakeWay>>();

/** How soon someone in this mood makes way, where `makeWay` is what the difficulty gives. */
export function makeWayInMood(makeWay: MakeWay, mood: DriverMood): MakeWay {
  if (mood.notices === 1) return makeWay;
  let mine = attention.get(mood);
  if (!mine) attention.set(mood, (mine = new WeakMap()));
  let own = mine.get(makeWay);
  if (!own) mine.set(makeWay, (own = { ...makeWay, honkM: makeWay.honkM * mood.notices, aheadSec: makeWay.aheadSec * mood.notices }));
  return own;
}

const moody = new WeakMap<DriverMood, WeakMap<TrafficProfile, TrafficProfile>>();

/** How a vehicle that drives by `profile` drives with someone in this mood at the wheel. */
export function profileInMood(profile: TrafficProfile, mood: DriverMood): TrafficProfile {
  if (mood === USUAL_MOOD) return profile;
  let mine = moody.get(mood);
  if (!mine) moody.set(mood, (mine = new WeakMap()));
  let own = mine.get(profile);
  if (!own) {
    const { turning, gap, swerve, honk } = profile;
    own = {
      ...profile,
      turning: { ...turning, brakeAccel: turning.brakeAccel * mood.braking },
      gap: { ...gap, queueM: gap.queueM + mood.roomM },
      swerve: { ...swerve, afterPlayerSec: swerve.afterPlayerSec * mood.patience, afterGreenSec: swerve.afterGreenSec * mood.patience, afterTrafficSec: swerve.afterTrafficSec * mood.patience },
      honk: { ...honk, patience: honk.patience * mood.patience },
    };
    mine.set(profile, own);
  }
  return own;
}
