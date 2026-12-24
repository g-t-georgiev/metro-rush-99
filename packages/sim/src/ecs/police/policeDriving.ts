import { createRng } from '@metro/content';
import { Vec3 } from '../../engine/math';
import { AgentPhysicsBody, RaycastVehicle, StaticCollider } from '../../engine/physics';
import { CitySim } from '../../game/citySim';
import { planPass } from '../../game/passTraffic';
import { lineOfSightClear, planRoadRoute, type RoutePoint } from '../../game/roadRoute';
import type { TrafficObstacle } from '../../game/trafficRules';
import { crossesWater, DEFAULT_RIDE_M, SAME_ROAD_M, staysOnLevel, waypointRadius } from '../aiSystems';
import { angleDiff, cornerSpeed } from '../../sim/aiDriver';
import { KinematicBodyComponent, PoliceBrainComponent } from '../components';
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
/** Nothing to pass on the way to something nearer than this, m. */
const PASS_MIN_M = 6;
/** Moving over, it aims at least this many seconds ahead: any nearer would be a swerve. */
const PASS_AIM_SEC = 0.6;
/** It stays this far behind a car it cannot pass, m, and never goes slower than this for it, m/s: it gives it a push. */
const PASS_GAP_M = 2;
const PASS_CREEP_MS = 2;
/** Posts up to this thick, and this far ahead at most, m: beyond that there is time to see. */
const POST_HALF_M = 0.6;
const POST_LOOK_M = 12;
/** It has to be slow enough this far before the middle of a bend, m. */
const BEND_BEFORE_M = 9;
/** Of a cop with no car of its own to ask (tests), m/s². */
const DEFAULT_GRIP = 13;

/** Finds a chasing cop its way: straight there where it can, by road where it cannot, round stopped cars. */
export class PoliceDriving {
  private readonly nearby: StaticCollider[] = [];
  /** Reused for the direct-seek waypoint, so a chase step allocates nothing. */
  private readonly leadPoint = { x: 0, z: 0 };

  /** How fast the way it last gave out may be driven, m/s: the bends on it and the cars in front. */
  public limitMs = Infinity;
  private readonly random = createRng(11);
  private readonly inWay: TrafficObstacle[] = [];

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

  /**
   * Steers a cop past the cars between it and `target`: into the free gap
   * beside them, or, with none, behind them. `limitMs` is how fast it may go.
   */
  public pass(city: CitySim, p: PoliceBrainComponent, body: Readonly<AgentPhysicsBody>, target: { x: number; z: number }): { x: number; z: number } {
    const { state: s } = this;
    const { x, y, z } = body.position;
    const dist = Math.hypot(target.x - x, target.z - z);
    if (dist < PASS_MIN_M) return target;
    const ux = (target.x - x) / dist;
    const uz = (target.z - z) / dist;
    // The way it goes, not the way it wants to: there is no passing while it still turns.
    const speedMs = Math.max(0, body.velocity.x * ux + body.velocity.z * uz);
    const me = { x, y, z, ux, uz, speedMs, halfWidth: body.halfWidth ?? 1, halfLength: body.halfLength ?? 2.2, offsetM: p.passM };
    const { pass } = s.tuning;
    const inWay = this.withPosts(city, x + ux * POST_LOOK_M, y, z + uz * POST_LOOK_M);
    const plan = planPass(me, inWay, pass, (side, at) => this.corridorClear(city, x, y, z, x + ux * at - uz * side, y, z + uz * at + ux * side));
    p.passM = plan?.offsetM ?? 0;
    if (!plan) return target;
    if (plan.behind) {
      const { gapM, speedMs: theirMs } = plan.behind;
      // Right up against something that will not move there is nothing to wait for: it pushes, or backs out.
      if (theirMs < 1 && gapM < PASS_GAP_M) return target;
      this.limitMs = Math.min(this.limitMs, Math.max(PASS_CREEP_MS, Math.max(0, theirMs) + Math.sqrt(2 * pass.brakeMs2 * Math.max(0, gapM - PASS_GAP_M))));
      return target;
    }
    // Over gently: turned too far off its way, it would have to slow down.
    const at = Math.max(PASS_MIN_M, plan.atM, speedMs * PASS_AIM_SEC);
    return { x: x + ux * at - uz * plan.offsetM, z: z + uz * at + ux * plan.offsetM };
  }

  /** The cars about, and the lamp posts and poles near (x, z): thin enough to slip between the lines `corridorClear` looks along. */
  private withPosts(city: CitySim, x: number, y: number, z: number): readonly TrafficObstacle[] {
    const all = this.inWay;
    all.length = 0;
    for (const o of this.state.obstacles) all.push(o);
    for (const c of city.spatialGrid.queryRadius(x, z, POST_LOOK_M, this.nearby)) {
      if (c.kind !== 'box' || c.max.y < y || c.min.y > y + 1) continue;
      const halfX = (c.max.x - c.min.x) / 2;
      const halfZ = (c.max.z - c.min.z) / 2;
      if (halfX > POST_HALF_M || halfZ > POST_HALF_M) continue;
      all.push({ x: c.min.x + halfX, y, z: c.min.z + halfZ, headingRad: 0, speedMs: 0, halfWidth: halfX, halfLength: halfZ });
    }
    return all;
  }

  /** How hard a cop corners, m/s²: as much of its car's grip, in this weather, as it dares to use now. */
  public grip(vehicle: Readonly<RaycastVehicle> | null): number {
    const holds = vehicle ? vehicle.config.lateralGrip * vehicle.weatherGripMultiplier : DEFAULT_GRIP;
    return holds * this.state.tuning.corner.gripShare[Math.max(1, this.state.heatLevel) - 1];
  }

  /** How fast a cop may go to make the bends on its way, braking in time: what the tyres hold in each, and now and then too much. */
  private bendLimit(p: PoliceBrainComponent, body: Readonly<AgentPhysicsBody>, vehicle: Readonly<RaycastVehicle> | null): number {
    const { corner } = this.state.tuning;
    const heat = Math.max(1, this.state.heatLevel) - 1;
    const grip = this.grip(vehicle);
    let limit = Infinity;
    let { x: fromX, z: fromZ } = body.position;
    let along = 0;
    for (let i = p.routeIndex; i + 1 < p.route.length; i++) {
      const at = p.route[i];
      const next = p.route[i + 1];
      along += Math.hypot(at.x - fromX, at.z - fromZ);
      if (along > corner.lookM) break;
      if (i === p.routeIndex && (at.node ?? -1) !== p.bendNode) {
        p.bendNode = at.node ?? -1;
        p.bendFactor = this.random() < corner.misjudgeShare[heat] ? corner.misjudgeBy : 1;
      }
      const turn = angleDiff(Math.atan2(-(at.x - fromX), -(at.z - fromZ)), Math.atan2(-(next.x - at.x), -(next.z - at.z)));
      const bendMs = cornerSpeed(turn, grip) * (i === p.routeIndex ? p.bendFactor : 1);
      if (Number.isFinite(bendMs)) limit = Math.min(limit, Math.sqrt(bendMs * bendMs + 2 * corner.brakeMs2 * Math.max(0, along - BEND_BEFORE_M)));
      ({ x: fromX, z: fromZ } = at);
    }
    return limit;
  }

  /**
   * Where a chasing cop steers: straight at the player while nothing stands
   * in between, or string-pulling shortcuts across open parks/plazas when following
   * a road route, weaving around stalled traffic and respecting red lights only on patrol.
   */
  public chaseWaypoint(
    city: CitySim,
    p: PoliceBrainComponent,
    { body, vehicle }: Readonly<Pick<KinematicBodyComponent, 'body' | 'vehicle'>>,
    leadX: number,
    leadY: number,
    leadZ: number,
    dt: number,
  ): { x: number; z: number } {
    const { x, y, z } = body.position;
    const { headingRad } = body;
    const speed = Math.hypot(body.velocity.x, body.velocity.z);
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
    this.limitMs = p.playerInSight ? Infinity : this.bendLimit(p, body, vehicle);
    return this.pass(city, p, body, wp);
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
