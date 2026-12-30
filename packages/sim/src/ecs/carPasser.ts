import type { Passing } from '@metro/content';
import { flatLength } from '../engine/math';
import type { AgentPhysicsBody, StaticCollider } from '../engine/physics';
import type { CitySim } from '../game/citySim';
import { planPass } from '../game/passTraffic';
import { lineOfSightClear } from '../game/roadRoute';
import type { TrafficObstacle } from '../game/trafficRules';
import { crossesWater, DEFAULT_RIDE_M, SAME_ROAD_M, staysOnLevel } from './aiSystems';

/** Half the width a car needs to drive straight at something: the car plus a little room. */
const CAR_HALF_LANE_M = 1.6;
/** Nothing to pass on the way to something nearer than this, m. */
const PASS_MIN_M = 6;
/** Moving over, it aims at least this many seconds ahead: any nearer would be a swerve. */
const PASS_AIM_SEC = 0.6;
/** It stays this far behind a car it cannot pass, m, and never goes slower than this for it, m/s: it gives it a push. */
const PASS_GAP_M = 2;
const PASS_CREEP_MS = 2;
/** Dropping back from a car it touches, it goes at this share of that one's pace. */
const DROP_BACK = 0.8;
/** Posts up to this thick, and this far ahead at most, m: beyond that there is time to see. */
const POST_HALF_M = 0.6;
const POST_LOOK_M = 12;

/** Where to steer to get past the cars ahead, how far that is to the side, and how fast to go at most. */
export interface WayPast {
  x: number;
  z: number;
  offsetM: number;
  limitMs: number;
}

/** Gets a driver in a hurry (a chasing cop, a street racer) past the cars in its way: round them where there is room, else it brakes. */
export class CarPasser {
  private readonly nearby: StaticCollider[] = [];
  private readonly inWay: TrafficObstacle[] = [];

  /** Whether a car can drive straight from a to b (heights are the cars'): at one level, with nothing solid or wet between. */
  public corridorClear(city: CitySim, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    if (Math.abs(by - ay) > SAME_ROAD_M) return false;
    const low = Math.max(0, Math.min(ay, by) - DEFAULT_RIDE_M);
    const high = Math.max(0, Math.max(ay, by) - DEFAULT_RIDE_M);
    const midX = (ax + bx) * 0.5;
    const midZ = (az + bz) * 0.5;
    const reach = flatLength(bx - ax, bz - az) * 0.5 + 4;
    const cols = city.spatialGrid.queryRadius(midX, midZ, reach, this.nearby);
    const len = flatLength(bx - ax, bz - az) || 1;
    const ox = (-(bz - az) / len) * CAR_HALF_LANE_M;
    const oz = ((bx - ax) / len) * CAR_HALF_LANE_M;
    return (
      lineOfSightClear(cols, ax, az, bx, bz, low, high) &&
      lineOfSightClear(cols, ax + ox, az + oz, bx + ox, bz + oz, low, high) &&
      lineOfSightClear(cols, ax - ox, az - oz, bx - ox, bz - oz, low, high) &&
      !crossesWater(city, ax, az, bx, bz, (ay + by) / 2) &&
      staysOnLevel(city, ax, ay, az, bx, by, bz)
    );
  }

  /**
   * The way past `others` between a car and `target`: into the free gap beside
   * them, or, with none, behind them. `passingM` is how far to the side it is
   * passing already. Its own body among `others` does not matter.
   */
  public past(city: CitySim, body: Readonly<AgentPhysicsBody>, target: Readonly<{ x: number; z: number }>, others: readonly TrafficObstacle[], rules: Readonly<Passing>, passingM: number): WayPast {
    const { x, y, z } = body.position;
    const straight: WayPast = { x: target.x, z: target.z, offsetM: 0, limitMs: Infinity };
    const dist = flatLength(target.x - x, target.z - z);
    if (dist < PASS_MIN_M) return { ...straight, offsetM: passingM };
    const ux = (target.x - x) / dist;
    const uz = (target.z - z) / dist;
    // The way it goes, not the way it wants to: there is no passing while it still turns.
    const speedMs = Math.max(0, body.velocity.x * ux + body.velocity.z * uz);
    const me = { x, y, z, ux, uz, speedMs, halfWidth: body.halfWidth ?? 1, halfLength: body.halfLength ?? 2.2, offsetM: passingM };
    const inWay = this.withPosts(city, others, x + ux * POST_LOOK_M, y, z + uz * POST_LOOK_M);
    const plan = planPass(me, inWay, rules, (side, at) => this.corridorClear(city, x, y, z, x + ux * at - uz * side, y, z + uz * at + ux * side));
    if (!plan) return straight;
    if (plan.behind) {
      const { gapM, speedMs: theirMs } = plan.behind;
      // Right up against something that will not move there is nothing to wait for: it pushes, or backs out.
      if (theirMs < 1 && gapM < PASS_GAP_M) return straight;
      if (rules.keepM !== undefined && gapM < rules.keepM) return { ...straight, limitMs: Math.max(PASS_CREEP_MS, theirMs * DROP_BACK) };
      return { ...straight, limitMs: Math.max(PASS_CREEP_MS, Math.max(0, theirMs) + Math.sqrt(2 * rules.brakeMs2 * Math.max(0, gapM - PASS_GAP_M))) };
    }
    // Over gently: turned too far off its way, it would have to slow down.
    const at = Math.max(PASS_MIN_M, plan.atM * (rules.overBy ?? 1), speedMs * PASS_AIM_SEC);
    // Late: only so fast that there is time to get over.
    const gapM = plan.atM - 2 * me.halfLength;
    const limitMs = rules.sideMs ? Math.max(PASS_CREEP_MS, gapM * (rules.sideMs / Math.abs(plan.offsetM))) : Infinity;
    return { x: x + ux * at - uz * plan.offsetM, z: z + uz * at + ux * plan.offsetM, offsetM: plan.offsetM, limitMs };
  }

  /** The cars about, and the lamp posts and poles near (x, z): thin enough to slip between the lines `corridorClear` looks along. */
  private withPosts(city: CitySim, others: readonly TrafficObstacle[], x: number, y: number, z: number): readonly TrafficObstacle[] {
    const all = this.inWay;
    all.length = 0;
    for (const o of others) all.push(o);
    for (const c of city.spatialGrid.queryRadius(x, z, POST_LOOK_M, this.nearby)) {
      if (c.kind !== 'box' || c.max.y < y || c.min.y > y + 1) continue;
      const halfX = (c.max.x - c.min.x) / 2;
      const halfZ = (c.max.z - c.min.z) / 2;
      if (halfX > POST_HALF_M || halfZ > POST_HALF_M) continue;
      all.push({ x: c.min.x + halfX, y, z: c.min.z + halfZ, headingRad: 0, speedMs: 0, halfWidth: halfX, halfLength: halfZ });
    }
    return all;
  }
}
