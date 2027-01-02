import type { WayRules } from '@metro/content';
import { flatLength } from '../../engine/math';
import type { RaycastVehicle } from '../../engine/physics';
import type { Post } from '../../engine/posts';
import type { PersonOnRoad } from '../../game/trafficRules';
import type { CarAbout } from '../lookAhead';
import { carsTouch } from '../traffic/wayPast';
import { DriveInHead } from './driveInHead';

/** Slower than this, m/s, a hit does little harm; and as slow as this it creeps up behind a car that stands. */
const HARMLESS_MS = 4;
const CREEP_MS = 2;
/** Two cars go the same way up to 45 degrees apart (cosine). */
const SAME_WAY = 0.7;
/** A hit this fast costs what the rules say, m/s: twice as fast four times that, but never nothing. */
const HARD_MS = 10;
const LEAST_HIT = 0.2;
/** One at the end of what it looks at counts this much less: there is time to do something about it. */
const LATE = 0.6;
/** Walls are held against the way in pieces this long, s, by both sides of the car, this much further out, m. */
const PIECE_SEC = 0.36;
const WALL_ROOM_M = 0.15;
/** One that crosses its way gets at most this much more room, m. */
const MOST_ACROSS_M = 1.2;
/** Passing a person nearer than this, m, is near. */
const PERSON_M = 0.9;
/** Where no way is free at its own speed, this many of the best ones are tried slower. */
const TRY_SLOWER = 4;

/** What a driver does about the player's car: goes round it, takes no notice, or means to hit it. */
export type Contact = 'avoid' | 'ignore' | 'wanted';

/** What a driver wants, and what is about: one look, which every way is held against. */
export interface WayQuestion {
  car: Readonly<RaycastVehicle>;
  /** Where to, how fast at most, and how hard it corners, m/s². */
  goalX: number;
  goalZ: number;
  speedMs: number;
  cornerAccel: number;
  cars: readonly Readonly<CarAbout>[];
  player: Readonly<CarAbout> | null;
  contact: Contact;
  posts: readonly Readonly<Post>[];
  /** How much posts count, 0..1. */
  postShare: number;
  people: readonly Readonly<PersonOnRoad>[];
  /** Whether nothing solid, posts aside, is on a line; (x, z) are in the world. */
  open(ax: number, az: number, bx: number, bz: number): boolean;
  /** What is under the wheels on the straight way there: nothing to drive on, or what it costs. */
  ground(x: number, z: number): number | null;
  /** Where it was going beside its way until now, m to the right, and whether it is to stay there while that is free. */
  keptM: number;
  hold: boolean;
}

/** The way to go: `sideM` to the right of the one to the goal once `aimM` on, no faster than `limitMs`. */
export interface Way {
  sideM: number;
  aimM: number;
  limitMs: number;
  /** Nothing is on it, as far as it looked. */
  clear: boolean;
}

interface Hit {
  cost: number;
  /** How far it gets before it, m; Infinity without one. */
  freeM: number;
  /** How fast it may still go when it gets there, m/s. */
  thereMs: number;
  /** Nobody brakes for this one. */
  light: boolean;
}

/**
 * Chooses a driver's way. It tries the one to the goal and some beside it, each
 * driven in the head as the car really turns, and adds up what every one costs:
 * cars, walls, posts and people on it, all in one sum, so that what is good for
 * one is never bad for another. It knows nothing of who drives; that is in the
 * rules and the question.
 */
export class WayChooser {
  private readonly drive = new DriveInHead();
  private readonly way: Way = { sideM: 0, aimM: 0, limitMs: Infinity, clear: true };
  private readonly self = { x: 0, y: 0, z: 0, headingRad: 0, halfWidth: 1, halfLength: 2.2 };
  private readonly there: CarAbout = { x: 0, y: 0, z: 0, headingRad: 0, halfWidth: 1, halfLength: 2.2, vx: 0, vz: 0 };
  /** The way the car points now. */
  private startHeading = 0;

  /** The answer is only good until the next question. */
  public choose(q: Readonly<WayQuestion>, rules: Readonly<WayRules>): Readonly<Way> {
    const ownMs = Math.max(0, q.car.forwardSpeedMs);
    const aimM = Math.max(rules.aimM, ownMs * rules.aimSec);
    const costOf = (sideM: number): number => Math.abs(sideM) * rules.sideCost + Math.abs(sideM - q.keptM) * rules.changeCost;
    if (q.hold && q.keptM !== 0) {
      const kept = this.along(q, rules, q.keptM, aimM, q.speedMs);
      if (kept && kept.freeM === Infinity) return this.answer(q.keptM, aimM, kept, rules);
    }
    const straight = this.along(q, rules, 0, aimM, q.speedMs)!;
    if (straight.freeM === Infinity && straight.cost <= 0) return this.answer(0, aimM, straight, rules);
    // Beside what is in the way by the time it gets there.
    const overM = straight.freeM === Infinity ? aimM : Math.max(aimM, straight.freeM);
    let best = { sideM: 0, hit: straight, sum: costOf(0) + straight.cost, mostMs: Infinity };
    const tried = [best];
    const sides = [...rules.sidesM.flatMap((m) => [m, -m]), ...(q.keptM === 0 ? [] : [q.keptM])].sort((a, b) => costOf(a) - costOf(b));
    for (const sideM of sides) {
      // Those after it only cost more.
      if (costOf(sideM) >= best.sum) break;
      const hit = this.along(q, rules, sideM, overM, q.speedMs);
      if (!hit) continue;
      const one = { sideM, hit, sum: costOf(sideM) + hit.cost, mostMs: Infinity };
      tried.push(one);
      if (one.sum < best.sum) best = one;
    }
    if (best.hit.freeM < Infinity && ownMs > HARMLESS_MS) {
      tried.sort((a, b) => a.sum - b.sum);
      for (const share of rules.slower) {
        const mostMs = Math.max(HARMLESS_MS, ownMs * share);
        for (const { sideM } of tried.slice(0, TRY_SLOWER)) {
          const fixed = costOf(sideM) + (ownMs - mostMs) * rules.slowerCost;
          if (fixed >= best.sum) continue;
          const hit = this.along(q, rules, sideM, overM, mostMs);
          if (hit && fixed + hit.cost < best.sum) best = { sideM, hit, sum: fixed + hit.cost, mostMs };
        }
      }
    }
    return this.answer(best.sideM, overM, best.hit, rules, best.mostMs);
  }

  private answer(sideM: number, aimM: number, { freeM, thereMs, light }: Readonly<Hit>, { brakeMs2, gapM }: Readonly<WayRules>, mostMs = Infinity): Way {
    const clear = freeM === Infinity;
    const limitMs = clear || light ? mostMs : Math.min(mostMs, Math.sqrt(thereMs ** 2 + 2 * brakeMs2 * Math.max(0, freeM - gapM)));
    return Object.assign(this.way, { sideM, aimM, limitMs, clear });
  }

  /** What is on the way that leads `sideM` beside the one to the goal within `aimM`; null where there is no ground for it. */
  private along(q: Readonly<WayQuestion>, rules: Readonly<WayRules>, sideM: number, aimM: number, mostMs: number): Hit | null {
    const { car, cars, player, posts, people } = q;
    const { x: x0, y, z: z0 } = car.position;
    const { halfWidth, halfLength, topSpeedMs } = car.config;
    const [gx, gz] = [q.goalX - x0, q.goalZ - z0];
    const goalM = flatLength(gx, gz) || 1;
    const [ux, uz] = [gx / goalM, gz / goalM];
    const [overX, overZ] = sideM === 0 ? [gx, gz] : [ux * aimM - uz * sideM, uz * aimM + ux * sideM];
    const overM = sideM === 0 ? goalM : aimM;
    const ground = sideM === 0 ? 0 : q.ground(x0 + overX, z0 + overZ);
    if (ground === null) return null;
    const { drive, self } = this;
    drive.start(car);
    Object.assign(self, { y, halfWidth, halfLength });
    // One it touches already is only in the way if this does not lead away from it.
    this.startHeading = drive.headingRad;
    const hit: Hit = { cost: ground, freeM: Infinity, thereMs: HARMLESS_MS, light: false };
    let near = 0;
    let [pieceX, pieceZ, pieceM, pieceSec, pieceRoom] = [x0, z0, 0, 0, -WALL_ROOM_M];
    for (let sec = 0; sec < rules.lookSec; sec += rules.stepSec) {
      // Past that point it goes straight on, the way to the goal.
      const past = drive.x * ux + drive.z * uz > overM - 2;
      drive.step(past ? drive.x + ux * 30 : overX, past ? drive.z + uz * 30 : overZ, mostMs, q.cornerAccel, topSpeedMs, rules.stepSec);
      const at = sec + rules.stepSec;
      [self.x, self.z, self.headingRad] = [x0 + drive.x, z0 + drive.z, drive.headingRad];
      const late = 1 - (LATE * at) / rules.lookSec;
      if (player && q.contact !== 'ignore' && this.touches(player, at, rules.roomM, rules.stepSec)) {
        if (q.contact === 'wanted') hit.cost -= rules.contactGain * late;
        else this.met(hit, player, rules.carCost * late);
        break;
      }
      const other = cars.find((c) => this.touches(c, at, rules.roomM, rules.stepSec) && !this.leavesBehind(c, at, x0, y, z0, rules.roomM, car));
      if (other) {
        this.met(hit, other, rules.carCost * late);
        break;
      }
      // What stands past the goal is none of its business: it turns off there, or looks again.
      if (drive.drivenM <= goalM) {
        const post = posts.find((p) => this.hitsPost(p, rules.postRoomM));
        if (post) {
          Object.assign(hit, { freeM: drive.drivenM, light: q.postShare < 1 });
          hit.cost += rules.postCost * q.postShare * hard(drive.speedMs) * late;
        }
        pieceSec += rules.stepSec;
        if (post || pieceSec >= PIECE_SEC || at + rules.stepSec >= rules.lookSec) {
          const [rx, rz] = [Math.cos(drive.headingRad), -Math.sin(drive.headingRad)];
          const room = halfWidth + WALL_ROOM_M;
          const was = halfWidth + pieceRoom;
          const open = [1, -1].every((side) => q.open(pieceX + rx * was * side, pieceZ + rz * was * side, self.x + rx * room * side, self.z + rz * room * side));
          if (!open) {
            Object.assign(hit, { freeM: pieceM, light: false });
            hit.cost += rules.wallCost * hard(drive.speedMs) * late;
            break;
          }
          [pieceX, pieceZ, pieceM, pieceSec, pieceRoom] = [self.x, self.z, drive.drivenM, 0, WALL_ROOM_M];
        }
        if (post) break;
      }
      for (const p of people) if (flatLength(p.x + p.vx * at - self.x, p.z + p.vz * at - self.z) < halfWidth + PERSON_M) near = Math.max(near, late);
    }
    hit.cost += near * rules.personCost;
    return hit;
  }

  /**
   * Whether the car, where it is by then, comes too near another. One that
   * crosses its way goes on between two looks: it gets that much more room, or
   * it would be missed where it only meets a corner.
   */
  private touches(c: Readonly<CarAbout>, sec: number, leastM: number, stepSec: number): boolean {
    const { self, there } = this;
    there.x = c.x + c.vx * sec;
    there.z = c.z + c.vz * sec;
    const reach = self.halfLength + self.halfWidth + c.halfLength + c.halfWidth + leastM;
    const farM2 = (there.x - self.x) ** 2 + (there.z - self.z) ** 2;
    if (farM2 > (reach + MOST_ACROSS_M) ** 2) return false;
    const across = Math.abs(c.vx * Math.cos(self.headingRad) - c.vz * Math.sin(self.headingRad));
    const acrossM = Math.min(MOST_ACROSS_M, (across * stepSec) / 2);
    if (farM2 > (reach + acrossM) ** 2) return false;
    [there.y, there.headingRad, there.halfWidth, there.halfLength] = [c.y, c.headingRad, c.halfWidth, c.halfLength];
    return carsTouch(self, there, leastM + acrossM);
  }

  /** Whether the car was that near already and is on its way away from it. */
  private leavesBehind(c: Readonly<CarAbout>, sec: number, x: number, y: number, z: number, roomM: number, { config }: Readonly<RaycastVehicle>): boolean {
    const farM = flatLength(c.x - x, c.z - z);
    if (farM > config.halfLength + config.halfWidth + c.halfLength + c.halfWidth + roomM) return false;
    if (!carsTouch({ x, y, z, headingRad: this.startHeading, halfWidth: config.halfWidth, halfLength: config.halfLength }, c, roomM)) return false;
    return flatLength(c.x + c.vx * sec - this.self.x, c.z + c.vz * sec - this.self.z) >= farM;
  }

  /** Runs into another car: the faster the worse, and it has to be as slow as that one by then. */
  private met(hit: Hit, c: Readonly<CarAbout>, cost: number): void {
    const { drive } = this;
    const [vx, vz] = [-Math.sin(drive.headingRad) * drive.speedMs, -Math.cos(drive.headingRad) * drive.speedMs];
    hit.freeM = drive.drivenM;
    // Behind one that stands it waits. One that faces another way may be waiting for it, and with both so polite neither would ever count as stuck.
    const behind = Math.cos(c.headingRad - drive.headingRad) > SAME_WAY;
    hit.thereMs = Math.max(behind ? CREEP_MS : HARMLESS_MS, -Math.sin(drive.headingRad) * c.vx - Math.cos(drive.headingRad) * c.vz);
    hit.cost += cost * hard(flatLength(vx - c.vx, vz - c.vz));
  }

  private hitsPost(p: Readonly<Post>, roomM: number): boolean {
    const { self } = this;
    const [dx, dz] = [p.x - self.x, p.z - self.z];
    const room = Math.max(p.halfWidth, p.halfLength) + roomM;
    const [fx, fz] = [-Math.sin(self.headingRad), -Math.cos(self.headingRad)];
    return Math.abs(dx * fx + dz * fz) < self.halfLength + room && Math.abs(dx * fz - dz * fx) < self.halfWidth + room;
  }
}

/** How much a hit at this speed counts. */
function hard(ms: number): number {
  return LEAST_HIT + (ms / HARD_MS) ** 2;
}
