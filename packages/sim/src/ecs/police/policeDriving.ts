import { atHeat, type DrivingRules } from '@metro/content';
import { createRng } from '@metro/content';
import { flatLength, Vec3 } from '../../engine/math';
import { AgentPhysicsBody, RaycastVehicle, StaticCollider } from '../../engine/physics';
import type { CityRoadNode } from '../../game/cityBake';
import { CitySim } from '../../game/citySim';
import { wrongWayCost } from '../../game/drivingRules';
import { roadEdgeKey } from '../../game/roadNetwork';
import { lineOfSightClear, planRoadRoute, type RoutePoint } from '../../game/roadRoute';
import { crossesWater, DEFAULT_RIDE_M, staysOnLevel, waypointRadius } from '../aiSystems';
import { angleDiff, cornerSpeed } from '../../sim/aiDriver';
import { CarPasser } from '../carPasser';
import { KinematicBodyComponent, PoliceBrainComponent } from '../components';
import { PoliceState } from './policeState';
import { PoliceWays } from './policeWays';

/** What of a cop's rules counts for its way by road. */
type RouteRules = Readonly<Pick<DrivingRules, 'oneWay' | 'cutsAcross'>>;

/** Slower than this a chasing cop is hardly moving, m/s. */
const ROLLING_MS = 5;
/** How often a cop with no line of sight replans its road route to the player. */
const CHASE_REPLAN_SEC = 1.0;
/** A shortcut leads no further off the way it is going than this (cosine: 60 degrees). */
const SHORTCUT_COS = 0.5;
/** A cop counts a chase waypoint as reached inside this radius (metres). */
const CHASE_WAYPOINT_RADIUS = 10;
/** It has to be slow enough this far before the middle of a bend, m. */
const BEND_BEFORE_M = 9;
/** From here a place is reached without a way by road, m. */
const ON_THE_SPOT_M = 120;
/** Of a cop with no car of its own to ask (tests), m/s². */
const DEFAULT_GRIP = 13;

/** Finds a chasing cop its way: straight there where it can, by road where it cannot. What is on it is PoliceWays'. */
export class PoliceDriving {
  private readonly nearby: StaticCollider[] = [];
  /** Reused for the direct-seek waypoint, so a chase step allocates nothing. */
  private readonly leadPoint = { x: 0, z: 0 };

  /** How fast the way it last gave out may be driven for its bends, m/s. */
  public limitMs = Infinity;
  private readonly random = createRng(11);
  private readonly passer = new CarPasser();

  /** Has a cop go there by the best way past all that is on it, once its goal is set. */
  public readonly ways: PoliceWays;

  constructor(private readonly state: PoliceState) {
    this.ways = new PoliceWays(state);
  }

  /** Whether nothing solid or wet is between a cop and the player near it, looked at every so often. */
  public straightThere(city: CitySim, p: PoliceBrainComponent, at: Readonly<Vec3>, player: Readonly<Vec3>, dt: number): boolean {
    const { state: s } = this;
    p.straightCheckSec -= dt;
    if (p.straightCheckSec > 0) return p.straightClear;
    p.straightCheckSec = s.tuning.sight.checkSec;
    const low = Math.max(0, Math.min(at.y, player.y) - DEFAULT_RIDE_M);
    const high = Math.max(0, Math.max(at.y, player.y) - DEFAULT_RIDE_M);
    const reach = flatLength(player.x - at.x, player.z - at.z) / 2 + 2;
    const cols = city.spatialGrid.near((at.x + player.x) / 2, (at.z + player.z) / 2, reach, this.nearby);
    p.straightClear = lineOfSightClear(cols, at.x, at.z, player.x, player.z, low, high) && !crossesWater(city, at.x, at.z, player.x, player.z, high + DEFAULT_RIDE_M) && staysOnLevel(city, at.x, at.y, at.z, player.x, player.y, player.z);
    return p.straightClear;
  }

  /** Whether a car can drive straight from a to b, see CarPasser. */
  public corridorClear(city: CitySim, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    return this.passer.corridorClear(city, ax, ay, az, bx, by, bz);
  }

  /** How far a cop who chases has to drive to a junction, turning round included, m. */
  public roadM({ roadGraph }: CitySim, at: Readonly<Vec3>, headingRad: number, { id, x, y = 0, z }: Readonly<CityRoadNode>): number {
    const { rules, tolls, tuning } = this.state;
    const going = { x: -Math.sin(headingRad), z: -Math.cos(headingRad), turnRoundM: tuning.chase.turnRoundM };
    const way = planRoadRoute(roadGraph, at.x, at.z, x, z, wrongWayCost(rules.chase), { from: at.y - DEFAULT_RIDE_M, to: y, going, tolls });
    const [first] = way;
    // No way by road is only a straight line to the place.
    if (way.length === 1 && first.node !== id && flatLength(x - at.x, z - at.z) > ON_THE_SPOT_M) return Infinity;
    let m = (first.x - at.x) * going.x + (first.z - at.z) * going.z < 0 ? going.turnRoundM : 0;
    let from: RoutePoint = { x: at.x, z: at.z };
    for (const to of way) {
      m += flatLength(to.x - from.x, to.z - from.z);
      if (from.node !== undefined && to.node !== undefined) m += tolls.get(roadEdgeKey(from.node, to.node)) ?? 0;
      from = to;
    }
    return m;
  }

  /** How hard a cop corners, m/s²: as much of its car's grip, in this weather, as it dares to use now. */
  public grip(vehicle: Readonly<RaycastVehicle> | null): number {
    const holds = vehicle ? vehicle.config.lateralGrip * vehicle.weatherGripMultiplier : DEFAULT_GRIP;
    return holds * atHeat(this.state.tuning.corner.gripShare, this.state.heatLevel);
  }

  /** How fast a cop may go to make the bends on its way, braking in time: what the tyres hold in each, and now and then too much. */
  private bendLimit(p: PoliceBrainComponent, body: Readonly<AgentPhysicsBody>, vehicle: Readonly<RaycastVehicle> | null): number {
    const { corner } = this.state.tuning;
    const grip = this.grip(vehicle);
    let limit = Infinity;
    let { x: fromX, z: fromZ } = body.position;
    let along = 0;
    for (let i = p.routeIndex; i + 1 < p.route.length; i++) {
      const at = p.route[i];
      const next = p.route[i + 1];
      along += flatLength(at.x - fromX, at.z - fromZ);
      if (along > corner.lookM) break;
      if (i === p.routeIndex && (at.node ?? -1) !== p.bendNode) {
        p.bendNode = at.node ?? -1;
        p.bendFactor = this.random() < atHeat(corner.misjudgeShare, this.state.heatLevel) ? corner.misjudgeBy : 1;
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
   * a road route.
   */
  public chaseWaypoint(
    city: CitySim,
    p: PoliceBrainComponent,
    { body, vehicle }: Readonly<Pick<KinematicBodyComponent, 'body' | 'vehicle'>>,
    leadX: number,
    leadY: number,
    leadZ: number,
    dt: number,
    rules: RouteRules,
  ): { x: number; z: number } {
    const { x, y, z } = body.position;
    const { headingRad } = body;
    const speed = flatLength(body.velocity.x, body.velocity.z);
    let wp = this.nextPoint(city, p, x, y, z, headingRad, speed, leadX, leadY, leadZ, dt, rules);
    // Sight comes and goes behind a corner or a lorry: only one that sees the player turns round for them at once.
    const ahead = flatLength(p.goingToX - x, p.goingToZ - z);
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
    return wp;
  }

  private nextPoint(city: CitySim, p: PoliceBrainComponent, x: number, y: number, z: number, headingRad: number, speed: number, leadX: number, leadY: number, leadZ: number, dt: number, rules: RouteRules): { x: number; z: number } {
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
      p.route = planRoadRoute(city.roadGraph, x, z, leadX, leadZ, wrongWayCost(rules), {
        from: y - DEFAULT_RIDE_M,
        to: leadY - DEFAULT_RIDE_M,
        toTheirLevel: true,
        tolls: s.tolls,
        going: { x: p.goingX, z: p.goingZ, turnRoundM: s.tuning.chase.turnRoundM, node },
      });
      p.routeIndex = 0;
    }
    let wp = p.route[p.routeIndex];
    while (p.routeIndex < p.route.length - 1 && flatLength(wp.x - x, wp.z - z) < waypointRadius(CHASE_WAYPOINT_RADIUS, speed)) {
      wp = p.route[++p.routeIndex];
    }
    // Diagonal shortcut / string-pull across open plazas, parks & alleys when on street level.
    if (rules.cutsAcross && y < 2.2 && p.route.length > p.routeIndex + 1) {
      const maxJump = Math.min(p.route.length - 1, p.routeIndex + 3);
      for (let k = maxJump; k > p.routeIndex; k--) {
        const cand = p.route[k];
        const away = flatLength(cand.x - x, cand.z - z);
        // Only one that leads on: one it turns back for is lost from sight as it turns, and then it turns back again.
        if ((cand.x - x) * p.goingX + (cand.z - z) * p.goingZ < SHORTCUT_COS * away * flatLength(p.goingX, p.goingZ)) continue;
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
