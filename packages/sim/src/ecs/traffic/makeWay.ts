import type { StaticCollider } from '../../engine/physics';
import { boxLocalPoint } from '../../engine/physics';
import { clamp } from '../../engine/math';
import type { CitySim } from '../../game/citySim';
import { STREET_RULES } from '../../game/content/streetRules';
import type { TrafficObstacle } from '../../game/trafficRules';
import type { TrafficBrainComponent } from '../components';

const RULES = STREET_RULES.makeWay;
/** Cars on another level are on another road, m. */
const SAME_ROAD_M = 2.5;
/** The two drive the same way: the cosine of the most they may differ. */
const SAME_WAY_DOT = 0.7;
/** Beside each other from this far before their bumpers meet, m. */
const BESIDE_M = 2;
/** Where it wants to be, give or take this, m. */
const THERE_M = 0.6;
/** Smaller moves aside are not worth it, m. */
const LEAST_SHIFT_M = 0.25;
/** Nobody starts to pull over this near a junction, m. */
const JUNCTION_M = 18;
/** The last look at the player keeps a driver aside for this long, s. */
const HOLD_SEC = 0.2;

/** The player's car as another driver sees it. */
export interface PlayerSeen {
  x: number;
  y: number;
  z: number;
  velX: number;
  velZ: number;
  /** Which way it points. */
  fwdX: number;
  fwdZ: number;
  halfWidth: number;
  halfLength: number;
}

/** Where a driver is on the road, one step. */
export interface OnRoad {
  self: Readonly<TrafficObstacle>;
  /** Along the road, the way it drives. */
  dirX: number;
  dirZ: number;
  /** Right of the middle of the road, m: its lane and the car. */
  lane: number;
  from: number;
  halfRoad: number;
  oneWay: boolean;
  toJunction: number;
}

/** Who and what is around, for finding room. */
export interface Around {
  city: CitySim;
  people: ReadonlyArray<{ x: number; y: number; z: number }>;
  cars: readonly TrafficObstacle[];
}

/** The player from the driver's seat: `gapM` behind its bumper (negative beside or ahead), `rightM` to the right, `closingMs` faster. */
function playerFrom(at: OnRoad, player: PlayerSeen) {
  const { self, dirX, dirZ } = at;
  const dx = player.x - self.x;
  const dz = player.z - self.z;
  const behind = -(dx * dirX + dz * dirZ);
  const lengths = (self.halfLength ?? 2.2) + player.halfLength;
  return {
    behind,
    gapM: behind - lengths,
    lengths,
    rightM: -dx * dirZ + dz * dirX,
    closingMs: player.velX * dirX + player.velZ * dirZ - (self.speedMs ?? 0),
  };
}

/**
 * Whether the player wants past this car: right behind it, in its path and
 * going the same way, and either honking or coming up fast. Someone in another
 * lane, or coming the other way (see `headOnThreat`), is no reason to pull over.
 */
export function holdsUpPlayer(at: OnRoad, player: PlayerSeen, honked: boolean, tier: { honkM: number; aheadSec: number }): boolean {
  if (Math.abs(player.y - (at.self.y ?? 0)) > SAME_ROAD_M) return false;
  if (player.fwdX * at.dirX + player.fwdZ * at.dirZ < SAME_WAY_DOT) return false;
  const { gapM, rightM, closingMs } = playerFrom(at, player);
  if (gapM < 0 || Math.abs(rightM) > (at.self.halfWidth ?? 1) + player.halfWidth + RULES.overlapM) return false;
  if (honked && gapM <= tier.honkM) return true;
  return closingMs >= RULES.closingMs && Math.hypot(player.velX, player.velZ) >= RULES.minSpeedMs && gapM <= closingMs * tier.aheadSec;
}

/** Whether going `side` (1 right, -1 left) would press the car on the player, who is beside it there. */
export function playerBeside(at: OnRoad, player: PlayerSeen, side: number): boolean {
  if (Math.abs(player.y - (at.self.y ?? 0)) > SAME_ROAD_M) return false;
  const { behind, lengths, rightM, closingMs } = playerFrom(at, player);
  // Someone much faster is beside it before it has moved over.
  const reach = lengths + BESIDE_M;
  return behind < reach + Math.max(0, closingMs) && behind > -reach && rightM * side > 0 && Math.abs(rightM) < at.halfRoad * 2;
}

/**
 * How drivers make way for the player: signal, move over on the side away from
 * the player where there is room, stay there until the player is past, and
 * then go back to their lane. Never across the middle of a two-way road.
 */
export class WayMaker {
  private readonly scratch: StaticCollider[] = [];

  /** One step of it; returns the share of its usual pace the driver goes at. */
  public step(brain: TrafficBrainComponent, at: OnRoad, player: PlayerSeen, honked: boolean, tier: MakeWayTier, around: Around, dt: number): number {
    if (brain.yieldCooldown > 0) brain.yieldCooldown = Math.max(0, brain.yieldCooldown - dt);
    if (brain.yieldTimer <= 0 && brain.yieldCooldown <= 0 && at.toJunction > JUNCTION_M && holdsUpPlayer(at, player, honked, tier)) {
      brain.yieldOffset = this.shiftFor(at, player, around);
      brain.yieldWait = tier.signalSec;
      brain.yieldTimer = tier.signalSec + RULES.forSec;
    }
    const now = at.from - at.lane;
    if (brain.yieldTimer <= 0) {
      const back = -Math.sign(brain.yieldOffset);
      if (back !== 0 && playerBeside(at, player, back)) return 1;
      const left = Math.abs(brain.yieldOffset) - RULES.backMs * dt;
      brain.yieldOffset = left > 0.01 ? -back * left : 0;
      return 1;
    }

    brain.yieldWait = Math.max(0, brain.yieldWait - dt);
    brain.yieldTimer = Math.max(0, brain.yieldTimer - dt);
    const toGo = brain.yieldOffset - now;
    // The player came up on that side after all: no further.
    if (Math.abs(toGo) > LEAST_SHIFT_M && playerBeside(at, player, Math.sign(toGo))) {
      brain.yieldOffset = Math.sign(now) === Math.sign(brain.yieldOffset) ? now : 0;
    }
    if (Math.abs(brain.yieldOffset) > LEAST_SHIFT_M && brain.yieldTimer < HOLD_SEC && this.stillComing(at, player, tier)) brain.yieldTimer = HOLD_SEC;
    if (brain.yieldTimer === 0) brain.yieldCooldown = RULES.againSec;
    const aside = brain.yieldWait === 0 && Math.abs(brain.yieldOffset) > LEAST_SHIFT_M && Math.abs(brain.yieldOffset - now) < THERE_M;
    return aside ? RULES.pace : 1;
  }

  private stillComing(at: OnRoad, player: PlayerSeen, tier: MakeWayTier): boolean {
    const { behind, gapM, lengths, closingMs } = playerFrom(at, player);
    if (Math.abs(player.y - (at.self.y ?? 0)) > SAME_ROAD_M || closingMs < 1) return false;
    return behind > -lengths - BESIDE_M && gapM <= Math.max(BESIDE_M, closingMs * tier.aheadSec);
  }

  /** How far aside, right of the lane (left below 0); 0 where there is no room. */
  private shiftFor(at: OnRoad, player: PlayerSeen, around: Around): number {
    const { rightM } = playerFrom(at, player);
    return rightM > RULES.centerM ? -this.roomLeft(at, around) : this.roomRight(at, around);
  }

  /** Over the curb a little, else on the edge of the road. */
  private roomRight(at: OnRoad, around: Around): number {
    const curb = clamp(at.halfRoad + RULES.curbM - at.lane, 0, RULES.maxShiftM);
    const shoulder = clamp(at.halfRoad - 1.5 - at.lane, 0, RULES.maxShiftM);
    for (const shift of curb - shoulder > LEAST_SHIFT_M ? [curb, shoulder] : [curb]) {
      if (shift > LEAST_SHIFT_M && this.isClear(at, at.lane + shift, around)) return shift;
    }
    return 0;
  }

  /** As far as its own side of the road goes. */
  private roomLeft(at: OnRoad, around: Around): number {
    const edge = (at.oneWay ? -at.halfRoad : 0) + (at.self.halfWidth ?? 1) + RULES.overlapM;
    const shift = Math.min(RULES.maxShiftM, at.lane - edge);
    return shift > LEAST_SHIFT_M && this.isClear(at, at.lane - shift, around) ? shift : 0;
  }

  /** Whether a car can drive over to `to` (right of the middle of the road): no one on foot near, no car and nothing solid. */
  private isClear(at: OnRoad, to: number, { city, people, cars }: Around): boolean {
    const { self, dirX, dirZ, from } = at;
    const y = self.y ?? 0;
    const half = self.halfWidth ?? 1;
    const reach = 6 + (self.speedMs ?? 0) * 0.8;
    const point = (ahead: number, lateral: number) => ({ x: self.x + dirX * ahead - dirZ * (lateral - from), z: self.z + dirZ * ahead + dirX * (lateral - from) });
    if (Math.abs(to) > at.halfRoad - 0.5) {
      for (let ahead = 0; ahead <= reach; ahead += RULES.peopleM) {
        const p = point(ahead, to);
        if (people.some((o) => Math.abs(o.y - y) < SAME_ROAD_M && (o.x - p.x) ** 2 + (o.z - p.z) ** 2 < RULES.peopleM ** 2)) return false;
      }
    }
    const side = Math.sign(to - from);
    for (const o of cars) {
      if (o === self || Math.abs((o.y ?? 0) - y) > SAME_ROAD_M) continue;
      const dx = o.x - self.x;
      const dz = o.z - self.z;
      const ahead = dx * dirX + dz * dirZ;
      const aside = (-dx * dirZ + dz * dirX) * side;
      const lengths = (self.halfLength ?? 2.2) + (o.halfLength ?? 2.2);
      if (ahead > -lengths - BESIDE_M && ahead < reach + lengths && aside > half * 0.5 && aside < Math.abs(to - from) + half + (o.halfWidth ?? 1) + RULES.overlapM) return false;
    }
    for (let ahead = 0; ahead <= reach; ahead += 3) {
      const p = point(ahead, to);
      if (!isSpotClear(city, p.x, y, p.z, 1.8, this.scratch)) return false;
    }
    const mid = point(0, from + (to - from) * 0.55);
    return Math.abs(to - from) <= 1.2 || isSpotClear(city, mid.x, y, mid.z, 1.2, this.scratch);
  }
}

/** What of it depends on the difficulty. */
export type MakeWayTier = { honkM: number; aheadSec: number; signalSec: number };

const local = { x: 0, z: 0 };

/** Whether a spot is clear of anything solid as high as a car. */
export function isSpotClear(city: CitySim, x: number, y: number, z: number, clearanceM: number, scratch: StaticCollider[]): boolean {
  if (!city.spatialGrid) return true;
  scratch.length = 0;
  for (const c of city.spatialGrid.queryRadius(x, z, clearanceM + 1.4, scratch)) {
    if (c.kind !== 'box' || c.max.y <= y - 0.3 || c.min.y >= y + 1.8) continue;
    const pt = c.turn ? boxLocalPoint(c.turn, x, z, local) : { x, z };
    const dx = pt.x - clamp(pt.x, c.min.x, c.max.x);
    const dz = pt.z - clamp(pt.z, c.min.z, c.max.z);
    if (dx * dx + dz * dz < clearanceM * clearanceM) return false;
  }
  return true;
}
