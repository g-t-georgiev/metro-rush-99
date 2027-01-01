import type { ECSWorld } from '@metro/shared';
import { PedestrianBrainComponent } from '../ecs/components';
import { isAbout } from '../ecs/walkersNear';
import { flatLength, lerp } from '../engine/math';
import { REPLAY_RULES } from '../game/content/replayRules';

const { people: PEOPLE } = REPLAY_RULES;
/** Who is out of reach by this much more is left out again, so that nobody comes and goes on the very edge, m. */
const EDGE_M = 15;
/** Turned by more than this from the last note, there is a new one, rad. */
const TURNED_RAD = 0.12;
/** Further than this between two looks, they were put somewhere else, m. */
const PUT_ELSEWHERE_M = 5;

/** Where one of the people was at one moment of a replay; `here` is false from the moment they are out of reach. */
export interface ReplayPersonKey {
  timeSec: number;
  here: boolean;
  x: number;
  y: number;
  z: number;
  headingRad: number;
  /** How much of a leap is still to come, 1 to 0, and of a hop below 0; 0 while they walk or stand. */
  leap: number;
}

export type ReplayPersonPose = Omit<ReplayPersonKey, 'timeSec' | 'here'>;

interface Track {
  keys: ReplayPersonKey[];
  /** Where they were seen since the last note: the last of it becomes one once they leave the straight way from there. */
  since: ReplayPersonKey[];
}

const turnTo = (from: number, to: number): number => Math.atan2(Math.sin(to - from), Math.cos(to - from));

/** Where they were at `timeSec`, on the straight way from `a` to `b`. */
function between(a: Readonly<ReplayPersonKey>, b: Readonly<ReplayPersonKey>, timeSec: number, out: ReplayPersonPose): void {
  const t = b.timeSec > a.timeSec ? (timeSec - a.timeSec) / (b.timeSec - a.timeSec) : 0;
  out.x = lerp(a.x, b.x, t);
  out.y = lerp(a.y, b.y, t);
  out.z = lerp(a.z, b.z, t);
  out.headingRad = a.headingRad + turnTo(a.headingRad, b.headingRad) * t;
  out.leap = a.leap === 0 || b.leap === 0 ? a.leap : lerp(a.leap, b.leap, t);
}

/**
 * The people near the player in a recording. Who walks straight on costs one
 * note at either end of the way, so a whole street takes little.
 */
export class ReplayPeopleNotes {
  private readonly tracks = new Map<number, Track>();
  private nextSec = 0;
  private readonly guess: ReplayPersonPose = { x: 0, y: 0, z: 0, headingRad: 0, leap: 0 };

  public clear(): void {
    this.tracks.clear();
    this.nextSec = 0;
  }

  /** The notes of everybody from `fromSec` on, by their place among the city's people, with where they are by now. */
  public *all(fromSec: number): Generator<[number, ReplayPersonKey[]]> {
    for (const [index, { keys, since }] of this.tracks) {
      const notes = since.length > 0 ? [...keys, since[since.length - 1]] : [...keys];
      const [first, next] = notes;
      if (first && next?.here && first.here && first.timeSec < fromSec) {
        // On their way when the recording begins.
        const at = { ...first, timeSec: fromSec };
        between(first, next, fromSec, at);
        notes[0] = at;
      }
      yield [index, notes];
    }
  }

  /** Lets go of what was before `timeSec`; `drop` takes it out of one list. */
  public forget(drop: (keys: ReplayPersonKey[]) => void): void {
    for (const [index, track] of this.tracks) {
      drop(track.keys);
      // Long out of reach: nothing of them is left to tell.
      if (track.since.length === 0 && track.keys.length === 1 && !track.keys[0].here) this.tracks.delete(index);
    }
  }

  public note(timeSec: number, world: ECSWorld, player: Readonly<{ x: number; z: number }>): void {
    if (timeSec < this.nextSec) return;
    this.nextSec = timeSec + PEOPLE.everySec;
    const ids = world.query(PedestrianBrainComponent);
    let shown = 0;
    for (let i = 0; i < ids.length; i++) {
      const ped = world.requireComponent(ids[i], PedestrianBrainComponent);
      const track = this.tracks.get(i);
      const isIn = track?.keys[track.keys.length - 1]?.here === true;
      const { x, y, z } = ped.position;
      const here = shown < PEOPLE.atOnce && flatLength(x - player.x, z - player.z) < PEOPLE.withinM + (isIn ? EDGE_M : 0) && isAbout(world, ids[i]);
      if (!here) {
        if (track && isIn) this.leave(track, timeSec);
        continue;
      }
      shown++;
      const leap = ped.diveTimer > 0 ? ped.diveTimer / ped.diveDuration : ped.hopTimer > 0 ? -ped.hopTimer / ped.hopDuration : 0;
      const now: ReplayPersonKey = { timeSec, here, x, y, z, headingRad: ped.headingRad, leap };
      if (track) this.follow(track, now);
      else this.tracks.set(i, { keys: [now], since: [] });
    }
  }

  private leave(track: Track, timeSec: number): void {
    this.noteLast(track);
    track.keys.push({ ...track.keys[track.keys.length - 1], timeSec, here: false });
  }

  private noteLast({ keys, since }: Track): void {
    if (since.length > 0) keys.push(since[since.length - 1]);
    since.length = 0;
  }

  private follow(track: Track, now: ReplayPersonKey): void {
    const { keys, since } = track;
    const last = keys[keys.length - 1];
    if (!last.here) {
      keys.push(now);
      return;
    }
    const before = since[since.length - 1] ?? last;
    if (flatLength(now.x - before.x, now.z - before.z) > PUT_ELSEWHERE_M) {
      this.leave(track, now.timeSec);
      keys.push(now);
      return;
    }
    if (!this.isStraight(last, since, now)) this.noteLast(track);
    since.push(now);
  }

  /** Whether somebody going straight from `last` to `now` would have been where they were seen in between. */
  private isStraight(last: ReplayPersonKey, since: readonly ReplayPersonKey[], now: ReplayPersonKey): boolean {
    if (since.length === 0) return true;
    if (last.leap !== 0 || now.leap !== 0 || since[since.length - 1].leap !== 0) return false;
    if (now.timeSec - last.timeSec > PEOPLE.longestSec || Math.abs(turnTo(last.headingRad, now.headingRad)) > TURNED_RAD) return false;
    const { guess } = this;
    return since.every((seen) => {
      between(last, now, seen.timeSec, guess);
      return Math.max(Math.abs(guess.x - seen.x), Math.abs(guess.y - seen.y), Math.abs(guess.z - seen.z)) < PEOPLE.strayM;
    });
  }
}

/** Where somebody was at that moment, in `out`; false when they were not in the picture. */
export function personAt(keys: readonly ReplayPersonKey[], timeSec: number, out: ReplayPersonPose): boolean {
  let lo = 0;
  let hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].timeSec <= timeSec) lo = mid + 1;
    else hi = mid;
  }
  const a = keys[lo - 1];
  if (!a?.here) return false;
  const next = keys[lo];
  between(a, next?.here ? next : a, timeSec, out);
  return true;
}
