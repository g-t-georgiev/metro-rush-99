import { Vec3 } from '../../engine/math';
import { StaticCollider } from '../../engine/physics';
import { CitySim } from '../../game/citySim';
import { lineOfSightClear, planRoadRoute, type RoutePoint } from '../../game/roadRoute';
import { crossesWater, DEFAULT_RIDE_M, SAME_ROAD_M, staysOnLevel, waypointRadius } from '../aiSystems';
import { PoliceBrainComponent } from '../components';
import { PoliceState } from './policeState';

/** Half the width a cop needs to drive straight at the player: the car plus a little room. */
const CAR_HALF_LANE_M = 1.6;
/** Slower than this a chasing cop is hardly moving, m/s. */
const ROLLING_MS = 5;
/** How often a cop with no line of sight replans its road route to the player. */
const CHASE_REPLAN_SEC = 1.0;
/** A shortcut leads no further off the way it is going than this (cosine: 60 degrees). */
const SHORTCUT_COS = 0.5;
/** A cop counts a chase waypoint as reached inside this radius (metres). */
const CHASE_WAYPOINT_RADIUS = 10;

/** Finds a chasing cop its way: straight there where it can, by road where it cannot, round stopped cars. */
export class PoliceDriving {
  private readonly nearby: StaticCollider[] = [];
  /** Reused for the direct-seek waypoint, so a chase step allocates nothing. */
  private readonly leadPoint = { x: 0, z: 0 };

  constructor(private readonly state: PoliceState) {}

  /** Whether nothing solid or wet is between a cop and the player near it, looked at every so often. */
  public straightThere(city: CitySim, p: PoliceBrainComponent, at: Readonly<Vec3>, player: Readonly<Vec3>, dt: number): boolean {
    const { state: s } = this;
    p.straightCheckSec -= dt;
    if (p.straightCheckSec > 0) return p.straightClear;
    p.straightCheckSec = s.tuning.sight.checkSec;
    const low = Math.max(0, Math.min(at.y, player.y) - DEFAULT_RIDE_M);
    const high = Math.max(0, Math.max(at.y, player.y) - DEFAULT_RIDE_M);
    const reach = Math.hypot(player.x - at.x, player.z - at.z) / 2 + 2;
    const cols = city.spatialGrid.queryRadius((at.x + player.x) / 2, (at.z + player.z) / 2, reach, this.nearby);
    p.straightClear = lineOfSightClear(cols, at.x, at.z, player.x, player.z, low, high) && !crossesWater(city, at.x, at.z, player.x, player.z, high + DEFAULT_RIDE_M) && staysOnLevel(city, at.x, at.y, at.z, player.x, player.y, player.z);
    return p.straightClear;
  }

  /** Whether a car can drive straight from a to b (heights are the cars'): at one level, with nothing solid or wet between. */
  public corridorClear(city: CitySim, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    if (Math.abs(by - ay) > SAME_ROAD_M) return false;
    const low = Math.max(0, Math.min(ay, by) - DEFAULT_RIDE_M);
    const high = Math.max(0, Math.max(ay, by) - DEFAULT_RIDE_M);
    const midX = (ax + bx) * 0.5;
    const midZ = (az + bz) * 0.5;
    const reach = Math.hypot(bx - ax, bz - az) * 0.5 + 4;
    const cols = city.spatialGrid.queryRadius(midX, midZ, reach, this.nearby);
    const len = Math.hypot(bx - ax, bz - az) || 1;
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

  /** Steer cleanly around stopped civilian cars blocking a pursuing cop's path while respecting buildings & water. */
  private weaveTraffic(city: CitySim, x: number, y: number, z: number, headingRad: number, target: { x: number; z: number }): { x: number; z: number } {
    const { state: s } = this;
    if (y > 2.2) return target;
    const tx = target.x - x;
    const tz = target.z - z;
    const tDist = Math.hypot(tx, tz);
    if (tDist < 6) return target;
    const ux = tx / tDist;
    const uz = tz / tDist;
    const rx = -uz;
    const rz = ux;

    let nearestAlong = Infinity;
    let nearestLat = 0;
    for (let i = 0; i < s.obstacles.length; i++) {
      const o = s.obstacles[i];
      if (Math.abs((o.y ?? 0) - y) > 2.5) continue;
      if ((o.speedMs ?? 0) > 12) continue;
      const dx = o.x - x;
      const dz = o.z - z;
      if (dx * dx + dz * dz < 1.5) continue; // self
      const along = dx * ux + dz * uz;
      if (along <= 1.5 || along >= Math.min(24, tDist - 2)) continue;
      const lat = dx * rx + dz * rz;
      if (Math.abs(lat) < 2.6 && along < nearestAlong) {
        nearestAlong = along;
        nearestLat = lat;
      }
    }
    if (!Number.isFinite(nearestAlong)) return target;

    const preferredSign = nearestLat >= 0 ? -1 : 1;
    for (const sign of [preferredSign, -preferredSign]) {
      const probeDist = Math.min(nearestAlong + 6, tDist);
      const wx = x + ux * probeDist + rx * (3.9 * sign);
      const wz = z + uz * probeDist + rz * (3.9 * sign);
      if (Math.cos(headingRad - Math.atan2(-(wx - x), -(wz - z))) > -0.2 && this.corridorClear(city, x, y, z, wx, y, wz)) {
        this.leadPoint.x = wx;
        this.leadPoint.z = wz;
        return this.leadPoint;
      }
    }
    return target;
  }

  /**
   * Where a chasing cop steers: straight at the player while nothing stands
   * in between, or string-pulling shortcuts across open parks/plazas when following
   * a road route, weaving around stalled traffic and respecting red lights only on patrol.
   */
  public chaseWaypoint(
    city: CitySim,
    p: PoliceBrainComponent,
    x: number,
    y: number,
    z: number,
    headingRad: number,
    speed: number,
    leadX: number,
    leadY: number,
    leadZ: number,
    dt: number,
  ): { x: number; z: number } {
    let wp = this.nextPoint(city, p, x, y, z, headingRad, speed, leadX, leadY, leadZ, dt);
    // Sight comes and goes behind a corner or a lorry: only one that sees the player turns round for them at once.
    const ahead = Math.hypot(p.goingToX - x, p.goingToZ - z);
    const back = (wp.x - x) * p.goingX + (wp.z - z) * p.goingZ < 0;
    p.turnSec = back && !p.playerInSight ? p.turnSec + dt : 0;
    // One that hardly moves is stuck, and needs another way now.
    if (speed > ROLLING_MS && p.turnSec > 0 && p.turnSec < this.state.tuning.chase.turnAfterSec && ahead > CHASE_WAYPOINT_RADIUS) wp = { x: p.goingToX, z: p.goingToZ };
    // Straight at the player is no place on a road to keep to: with a wall in between, it goes round at once.
    p.goingToX = p.playerInSight ? x : wp.x;
    p.goingToZ = p.playerInSight ? z : wp.z;
    p.goingX = wp.x - x;
    p.goingZ = wp.z - z;
    return this.weaveTraffic(city, x, y, z, headingRad, wp);
  }

  private nextPoint(city: CitySim, p: PoliceBrainComponent, x: number, y: number, z: number, headingRad: number, speed: number, leadX: number, leadY: number, leadZ: number, dt: number): { x: number; z: number } {
    const { state: s } = this;
    p.sightCheckSec -= dt;
    if (p.sightCheckSec <= 0) {
      p.sightCheckSec = s.tuning.sight.checkSec;
      const inSight = this.corridorClear(city, x, y, z, leadX, leadY, leadZ);
      if (!inSight && p.playerInSight) p.replanSec = 0;
      p.playerInSight = inSight;
    }
    this.leadPoint.x = leadX;
    this.leadPoint.z = leadZ;
    if (p.playerInSight) {
      p.route.length = 0;
      return this.leadPoint;
    }
    p.replanSec -= dt;
    if (p.replanSec <= 0 || p.routeIndex >= p.route.length) {
      p.replanSec = CHASE_REPLAN_SEC;
      // Fresh on the chase, it goes the way it faces.
      if (p.goingX === 0 && p.goingZ === 0) [p.goingX, p.goingZ] = [-Math.sin(headingRad), -Math.cos(headingRad)];
      const next: RoutePoint | undefined = p.route[p.routeIndex];
      const node = next?.node !== undefined && this.corridorClear(city, x, y, z, next.x, (next.y ?? 0) + DEFAULT_RIDE_M, next.z) ? next.node : undefined;
      p.route = planRoadRoute(city.roadGraph, x, z, leadX, leadZ, 1, {
        from: y - DEFAULT_RIDE_M,
        to: leadY - DEFAULT_RIDE_M,
        going: { x: p.goingX, z: p.goingZ, turnRoundM: s.tuning.chase.turnRoundM, node },
      });
      p.routeIndex = 0;
    }
    let wp = p.route[p.routeIndex];
    while (p.routeIndex < p.route.length - 1 && Math.hypot(wp.x - x, wp.z - z) < waypointRadius(CHASE_WAYPOINT_RADIUS, speed)) {
      wp = p.route[++p.routeIndex];
    }
    // Diagonal shortcut / string-pull across open plazas, parks & alleys when on street level.
    if (y < 2.2 && p.route.length > p.routeIndex + 1) {
      const maxJump = Math.min(p.route.length - 1, p.routeIndex + 3);
      for (let k = maxJump; k > p.routeIndex; k--) {
        const cand = p.route[k];
        const away = Math.hypot(cand.x - x, cand.z - z);
        // Only one that leads on: one it turns back for is lost from sight as it turns, and then it turns back again.
        if ((cand.x - x) * p.goingX + (cand.z - z) * p.goingZ < SHORTCUT_COS * away * Math.hypot(p.goingX, p.goingZ)) continue;
        if (away <= 130 && this.corridorClear(city, x, y, z, cand.x, (cand.y ?? 0) + DEFAULT_RIDE_M, cand.z)) {
          p.routeIndex = k;
          wp = cand;
          break;
        }
      }
    }
    return wp ?? this.leadPoint;
  }
}
