import { createRng } from '@metro/content';
import { ECSWorld, EntityId, System, SystemContext } from '@metro/shared';
import { clamp } from '../../engine/math';
import type { AgentPhysicsBody } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';
import { approachOf } from '../../game/junctions';
import { buildEdgeLookup, type CityRoadEdge, roadEdgeKey } from '../../game/roadNetwork';
import { followSpeedLimit } from '../../game/trafficRules';
import { crossesWater } from '../aiSystems';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, RouteFollowerComponent, SteeringComponent } from '../components';
import { CityResource } from '../resources';
import type { PoliceControlRoom } from './policeControlRoom';
import { PoliceState } from './policeState';

/** From the middle of a parked car to the edge of the road: it may end up to 0.3 m further over than it aims. */
const KERB_M = 1.25;
/** The lane beside a parked car is at least this far from it, middle to middle: drivers queue behind whatever stands nearer. */
const PASSING_M = 3;
/** Room between a parked car and the junctions either end, past where cars wait there. */
const JUNCTION_CLEAR_M = 14;
/** It starts to pull over this far before its place and is at the kerb by STRAIGHT_M before it, braking this hard; it decides to DECIDE_M ahead. */
const PULL_OVER_M = 26;
const STRAIGHT_M = 8;
const PULL_OVER_MS2 = 2.5;
const DECIDE_M = 40;
/** This near its place it is there, m. */
const THERE_M = 1;
/** Pushed this far from it, it drives on. */
const MOVED_M = 4;
/** Held to less than this by the cars ahead, it gives the place up, m/s. */
const BLOCKED_MS = 0.5;
/** Room for the car itself where it starts to pull over, m. */
const CAR_LENGTH_M = 5;
/** Nobody else stands this near the place, m. */
const SPOT_CLEAR_M = 14;
/** It pulls out once nobody who drives is this far behind it, or beside it, m. */
const PULL_OUT_BEHIND_M = 32;
const PULL_OUT_AHEAD_M = 7;

/**
 * Has some of the free cops wait at the kerb with the engine running while the
 * others drive round: one that has driven long enough pulls over on the street
 * it is on, clear of the lane, and later drives on. PolicePatrolSystem drives
 * those who don't stand by; anything that puts one on a chase or a roadblock
 * ends it.
 */
export class PoliceStandbySystem extends System {
  public readonly name = 'PoliceStandbySystem';
  private readonly random = createRng(7);
  private edgesFor: readonly CityRoadEdge[] | undefined;
  private edges = new Map<string, CityRoadEdge>();

  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { state: s } = this;
    const { cops, player, escapeCops, waiting } = s.step;
    const { city } = world.requireResource(CityResource);
    const { share, cruiseSec, staySec } = s.tuning.standby;
    let parked = 0;
    for (const id of cops) if (world.requireComponent(id, PoliceBrainComponent).standby) parked++;
    for (let i = 0; i < cops.length; i++) {
      const id = cops[i];
      const p = world.requireComponent(id, PoliceBrainComponent);
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      const free = world.requireComponent(id, ActiveComponent).active && !p.reserve && !p.wrecked && !p.chasing && !p.roadblock && !p.hunting && p.searchTimer <= 0 && !p.offRoute && !(waiting && i < escapeCops);
      const far = Math.hypot(player.position.x - body.position.x, player.position.z - body.position.z) > this.state.tuning.patrol.maxM;
      if (!free || far) {
        if (p.standby) this.driveOn(world, id, p, cruiseSec);
        continue;
      }
      if (p.standbySec < 0) p.standbySec = this.random() < share ? 0 : this.between(cruiseSec);
      const route = world.requireComponent(id, RouteFollowerComponent);
      if (!p.standby) {
        p.standbySec = Math.max(0, p.standbySec - ctx.dt);
        if (p.standbySec > 0 || parked >= Math.round(share * cops.length) || !this.pickSpot(world, city, p, route, body)) continue;
        p.standby = true;
        this.control.order(world, id, 'wait', 'curb', { x: p.standbyX, y: body.position.y, z: p.standbyZ });
        p.standbySec = this.between(staySec);
        parked++;
      }
      if (!this.wait(city, id, p, route, body, world.requireComponent(id, SteeringComponent), ctx.dt)) this.driveOn(world, id, p, cruiseSec);
    }
  }

  private driveOn(world: ECSWorld, id: EntityId, p: PoliceBrainComponent, cruiseSec: readonly [number, number]): void {
    p.standby = false;
    if (p.order.job === 'wait') this.control.order(world, id, 'patrol', 'drive-on');
    p.standbySec = this.between(cruiseSec);
  }

  private between([lo, hi]: readonly [number, number]): number {
    return lo + this.random() * (hi - lo);
  }

  /** The street a cop drives along and how far down it (x, z) is, with how far to the right of its middle. */
  private street(city: CitySim, route: Readonly<RouteFollowerComponent>, x: number, z: number) {
    const { nodes, edges } = city.roadGraph;
    if (this.edgesFor !== edges) {
      this.edgesFor = edges;
      this.edges = buildEdgeLookup(edges);
    }
    const edge = this.edges.get(roadEdgeKey(route.currentNodeId, route.targetNodeId));
    const from = nodes[route.currentNodeId];
    const to = nodes[route.targetNodeId];
    if (!edge || !from || !to) return null;
    const lengthM = Math.hypot(to.x - from.x, to.z - from.z) || 1;
    const ux = (to.x - from.x) / lengthM;
    const uz = (to.z - from.z) / lengthM;
    const alongM = (x - from.x) * ux + (z - from.z) * uz;
    return { edge, from, to, ux, uz, lengthM, alongM, rightM: (z - from.z) * ux - (x - from.x) * uz };
  }

  /** Picks a place at the kerb of the street the cop is on; false when that street has none, or not in time. */
  private pickSpot(world: ECSWorld, city: CitySim, p: PoliceBrainComponent, route: Readonly<RouteFollowerComponent>, body: Readonly<AgentPhysicsBody>): boolean {
    const st = this.street(city, route, body.position.x, body.position.z);
    if (!st || st.edge.freeway || (st.from.y ?? 0) > 0.05 || (st.to.y ?? 0) > 0.05) return false;
    const rightM = st.edge.halfWidth - KERB_M;
    if (rightM - Math.abs(route.laneOffset) < PASSING_M || Math.abs(st.rightM - route.laneOffset) > 2) return false;
    const { from, to } = st;
    const stopM = (a: number, b: number): number => {
      const m = approachOf(city.roadGraph, a, b)?.stopM ?? 10;
      return Number.isFinite(m) ? m : 10;
    };
    const lo = Math.max(st.alongM + DECIDE_M, stopM(to.id, from.id) + JUNCTION_CLEAR_M);
    const hi = st.lengthM - stopM(from.id, to.id) - JUNCTION_CLEAR_M;
    if (lo > hi) return false;
    const at = this.between([lo, hi]);
    const x = from.x + st.ux * at - st.uz * rightM;
    const z = from.z + st.uz * at + st.ux * rightM;
    // Nobody stands there, nor at the curb on the way over to it.
    const stands = this.state.obstacles.some((o) => {
      if ((o.speedMs ?? 0) >= 1) return false;
      const before = (x - o.x) * st.ux + (z - o.z) * st.uz;
      const aside = Math.abs((o.x - x) * st.uz - (o.z - z) * st.ux);
      return Math.hypot(o.x - x, o.z - z) < SPOT_CLEAR_M || (before > 0 && before < PULL_OVER_M + CAR_LENGTH_M && aside < PASSING_M - 0.5);
    });
    if (stands) return false;
    // Nor is anyone else on the way there.
    const taken = this.state.step.cops.some((id) => {
      const o = world.requireComponent(id, PoliceBrainComponent);
      return o.standby && Math.hypot(o.standbyX - x, o.standbyZ - z) < SPOT_CLEAR_M;
    });
    if (taken) return false;
    if (crossesWater(city, body.position.x, body.position.z, x, z)) return false;
    p.standbyX = x;
    p.standbyZ = z;
    return true;
  }

  /** Pulls over, then waits; false once it is time to drive on, or it is nowhere near its place any more. */
  private wait(city: CitySim, id: number, p: PoliceBrainComponent, route: Readonly<RouteFollowerComponent>, body: Readonly<AgentPhysicsBody>, steer: SteeringComponent, dt: number): boolean {
    const { x, z } = body.position;
    const st = this.street(city, route, x, z);
    if (!st) return false;
    const spotAlongM = (p.standbyX - st.from.x) * st.ux + (p.standbyZ - st.from.z) * st.uz;
    const spotRightM = (p.standbyZ - st.from.z) * st.ux - (p.standbyX - st.from.x) * st.uz;
    const leftM = spotAlongM - st.alongM;
    if (leftM < -MOVED_M || Math.abs(st.rightM) > st.edge.halfWidth + MOVED_M || Math.abs(spotRightM) > st.edge.halfWidth) return false;
    if (leftM <= THERE_M) {
      steer.stop();
      if (Math.abs(st.rightM - spotRightM) > MOVED_M) return false;
      p.standbySec -= dt;
      return p.standbySec > 0 || !this.mayPullOut(id, st.ux, st.uz, x, z, spotRightM - route.laneOffset);
    }
    const self = this.state.obstacleOf.get(id);
    let speed = Math.min(this.state.tuning.patrol.speedMs, Math.sqrt(2 * PULL_OVER_MS2 * leftM));
    if (self) {
      const room = followSpeedLimit(self, this.state.obstacles, this.state.tuning.patrol.speedMs);
      // Somebody stands in the way: not here, then.
      if (room < BLOCKED_MS) return false;
      speed = Math.min(speed, room);
    }
    const aimM = Math.min(leftM + 3, clamp(6 + Math.hypot(body.velocity.x, body.velocity.z) * 0.4, 6, 12));
    const over = clamp((PULL_OVER_M - (leftM - aimM)) / (PULL_OVER_M - STRAIGHT_M), 0, 1);
    const rightM = route.laneOffset + (spotRightM - route.laneOffset) * over;
    const at = st.alongM + aimM;
    steer.seek(st.from.x + st.ux * at - st.uz * rightM, st.from.z + st.uz * at + st.ux * rightM, speed, 2.6);
    if (over > 0) steer.signal = 1;
    return true;
  }

  /** Whether the lane beside a parked cop, `laneM` to its left, is free to pull out into. */
  private mayPullOut(id: number, ux: number, uz: number, x: number, z: number, laneM: number): boolean {
    const { obstacles, obstacleOf, step } = this.state;
    const self = obstacleOf.get(id);
    const inWay = (ox: number, oz: number): boolean => {
      const along = (ox - x) * ux + (oz - z) * uz;
      const left = (ox - x) * uz - (oz - z) * ux;
      return along > -PULL_OUT_BEHIND_M && along < PULL_OUT_AHEAD_M && Math.abs(left - laneM) < PASSING_M;
    };
    return !inWay(step.player.position.x, step.player.position.z) && !obstacles.some((o) => o !== self && inWay(o.x, o.z));
  }
}
