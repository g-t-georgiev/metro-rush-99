import { createRng } from '@metro/content';
import { ECSWorld, System, SystemContext } from '@metro/shared';
import { flatLength, quat, vec3 } from '../../engine/math';
import type { StaticCollider } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';
import { STREET_RULES } from '../../game/content/streetRules';
import { type CurbSpot, CurbSpots, type KeptClear } from '../../game/curbSpots';
import { closesStreets, noTraffic } from '../../game/mission/blocks';
import type { MissionDefinition } from '../../game/missions';
import type { CityRoadEdge } from '../../game/roadNetwork';
import { curbFullness } from '../../game/streetFullness';
import { isSpotVisibleToPlayer } from '../../game/trafficBubble';
import type { TrafficAISystem } from '../aiSystems';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, PlayerVehicleComponent, PoliceBrainComponent, RouteFollowerComponent, SteeringComponent, TrafficBrainComponent } from '../components';
import { CityResource, MissionResource } from '../resources';

const RULES = STREET_RULES.parked;
/** Streets looked at for free places each step, and at most this many looks at whether the player sees one. */
const STREETS_PER_STEP = 60;
const LOOKS_PER_STEP = 2;
/** No other parked car is this near a place, m, and nobody who drives: a police car waiting at the curb has to get out, too. */
const TAKEN_M = 5.5;
const DRIVER_CLEAR_M = 26;
/** Nor does one appear nearer to the player than this, not even at a fresh start, m. */
const FRESH_CLEAR_M = 14;
/** Slower than this the player goes where the car points, m/s. */
const MOVING_MS = 3;
/** A car that has pulled out signals until it is this near its lane, m. */
const IN_LANE_M = 0.6;
/** Half the width of the lane that has to be free beside one that pulls out, m. */
const LANE_HALF_M = 3;

interface Car {
  id: number;
  parked: ParkedCarComponent;
  kin: KinematicBodyComponent;
  active: ActiveComponent;
}

/**
 * Parks cars at the curb round the player and lets one drive off now and then.
 * They come and go out of sight. One that has pulled out is ordinary traffic
 * (TrafficAISystem), over the usual number, so it leaves the streets again
 * once nobody sees it and is free to stand at the curb elsewhere. There are
 * none on closed streets, in events without traffic, and where the player's
 * car does not touch others (`allowed`).
 */
export class ParkedCarSystem extends System {
  public readonly name = 'ParkedCarSystem';
  /** Off, there are none at all. */
  public allowed = true;

  private readonly random = createRng(97);
  private readonly forward = vec3.create();
  private readonly cars: Car[] = [];
  private readonly scratch: StaticCollider[] = [];
  private spots: CurbSpots | null = null;
  private spotsFor: CitySim | null = null;
  private street = 0;
  private look = 0;
  /** Which way the player drives. */
  private readonly way = { x: 0, z: -1 };
  /** The player was just put here: places fill up at once. */
  private fresh = true;
  /** The share of places that is taken now. */
  private share = 0;
  /** The race the player drew and is driving: its places are kept clear like those of the city's missions. */
  private ownRace: MissionDefinition | null = null;
  private nextLeaveSec = RULES.leave.everySec[0];

  /** `missionPlaces` are kept clear. */
  constructor(
    private readonly traffic: TrafficAISystem,
    private readonly missionPlaces: readonly KeptClear[],
  ) {
    super();
  }

  /** Call when the player is put somewhere: the cars there stand there from the start. */
  public startAfresh(world: ECSWorld): void {
    for (const id of world.query(ParkedCarComponent, ActiveComponent)) if (world.requireComponent(id, ParkedCarComponent).parked) world.requireComponent(id, ActiveComponent).active = false;
    this.fresh = true;
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const city = world.getResource(CityResource)?.city;
    const players = world.query(PlayerVehicleComponent);
    if (!city?.roadGraph.edges || players.length === 0) return;
    if (this.spotsFor !== city) {
      this.spotsFor = city;
      this.spots = new CurbSpots(city, this.missionPlaces, RULES);
    }
    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const { cars } = this;
    cars.length = 0;
    for (const id of world.query(ParkedCarComponent, KinematicBodyComponent, ActiveComponent)) {
      cars.push({ id, parked: world.requireComponent(id, ParkedCarComponent), kin: world.requireComponent(id, KinematicBodyComponent), active: world.requireComponent(id, ActiveComponent) });
    }
    if (cars.length === 0) return;

    const manager = world.getResource(MissionResource)?.manager;
    const mission = manager?.eventRunning ? manager.getCurrentMission() : null;
    const open = this.allowed && this.traffic.enabled && !(mission && (noTraffic(mission) || closesStreets(mission)));
    // By time of day and difficulty. Where that changes, those in sight stay as they are.
    const full = curbFullness(this.traffic.timeOfDay, this.traffic.difficulty);
    this.share = full.share;
    const wanted = open ? Math.round(Math.min(cars.length, full.cars) * Math.min(1, this.traffic.density * this.traffic.frameBudgetScale)) : 0;

    const { x: vx, z: vz } = player.velocity;
    const speed = flatLength(vx, vz);
    const facing = quat.getForward(this.forward, player.rotation);
    Object.assign(this.way, speed > MOVING_MS ? { x: vx / speed, z: vz / speed } : { x: facing.x, z: facing.z });

    const sees = (x: number, z: number): boolean => isSpotVisibleToPlayer(city, this.traffic.frustum, player.position.x, player.position.z, x, z, this.scratch);
    this.ownRace = mission?.own ? mission : null;
    this.clearOne(player.position, wanted, sees);
    for (const c of cars) if (c.active.active) this.keep(world, c, ctx.dt);
    if (wanted > 0) {
      this.fill(world, player.position, wanted, sees);
      this.letLeave(world, player, ctx.dt);
    }
    this.fresh = false;
  }

  /** How far off a place is, m: less for one on the way ahead, which the player sees from afar and is soon at. */
  private farOff(player: { x: number; z: number }, x: number, z: number): number {
    const [dx, dz] = [x - player.x, z - player.z];
    const far = flatLength(dx, dz);
    const ahead = dx * this.way.x + dz * this.way.z;
    return ahead > 0 && Math.abs(dx * this.way.z - dz * this.way.x) < RULES.ahead.wideM ? far * RULES.ahead.counts : far;
  }

  /** Takes one that is far off, was hit, stands where nobody does at this time, or is one too many out of the streets, unseen. A different one is looked at each step. */
  private clearOne(player: { x: number; z: number }, wanted: number, sees: (x: number, z: number) => boolean): void {
    const c = this.cars[this.look++ % this.cars.length];
    if (!c.active.active || !c.parked.parked) return;
    const { x, z } = c.kin.body.position;
    const standing = this.cars.reduce((n, o) => n + (o.active.active && o.parked.parked ? 1 : 0), 0);
    if (this.farOff(player, x, z) < RULES.dropM && !c.parked.knocked && c.parked.rank < this.share && standing <= wanted) return;
    if (!sees(x, z)) c.active.active = false;
  }

  /** What a car at the curb does: nothing, or flash its lights for a while when it was hit. */
  private keep(world: ECSWorld, { id, parked, kin }: Car, dt: number): void {
    const brain = world.requireComponent(id, TrafficBrainComponent);
    if (!parked.parked) {
      if (parked.leavingSec < 0) return;
      // On its way out: it signals until it is in the lane.
      if (Math.abs(brain.yieldOffset) > IN_LANE_M) brain.signalDir = -Math.sign(brain.yieldOffset) as -1 | 1;
      else parked.leavingSec = -1;
      return;
    }
    world.requireComponent(id, SteeringComponent).stop();
    const { x, z } = kin.body.position;
    if (!parked.knocked && flatLength(x - parked.x, z - parked.z) > RULES.knockedM) {
      parked.knocked = true;
      parked.leavingSec = -1;
      parked.alarmSec = RULES.alarmSec;
    }
    parked.alarmSec = Math.max(0, parked.alarmSec - dt);
    brain.signalDir = parked.alarmSec > 0 ? 2 : parked.leavingSec > 0 ? this.outward(brain) : 0;
  }

  private outward(brain: TrafficBrainComponent): -1 | 1 {
    return brain.yieldOffset < 0 ? 1 : -1;
  }

  /** Puts cars that are free on free places round the player. */
  private fill(world: ECSWorld, player: { x: number; y: number; z: number }, wanted: number, sees: (x: number, z: number) => boolean): void {
    const free = this.cars.filter((c) => !c.active.active);
    let room = wanted - (this.cars.length - free.length);
    if (free.length === 0 || room <= 0) return;
    const spots = this.spots!;
    if (this.fresh) {
      // The nearest places first; not right beside the player.
      const near = spots.streets
        .flatMap((e) => (this.mayReach(world, e, player) ? spots.along(e).filter((s) => s.rank < this.share).map((s) => ({ s, far: this.farOff(player, s.x, s.z) })) : []))
        .filter(({ s, far }) => far < RULES.fillM && flatLength(s.x - player.x, s.z - player.z) > FRESH_CLEAR_M)
        .sort((a, b) => a.far - b.far);
      for (const { s } of near) {
        if (room <= 0) return;
        if (this.taken(world, s)) continue;
        this.park(world, free.pop()!, s);
        room--;
      }
      return;
    }
    const total = spots.streets.length;
    let looks = LOOKS_PER_STEP;
    for (let k = Math.min(total, STREETS_PER_STEP); k > 0; k--) {
      this.street = (this.street + 1) % total;
      const e = spots.streets[this.street];
      if (!this.mayReach(world, e, player)) continue;
      for (const s of spots.along(e)) {
        if (s.rank >= this.share || this.farOff(player, s.x, s.z) > RULES.fillM || this.taken(world, s)) continue;
        if (looks-- <= 0) return;
        if (sees(s.x, s.z)) continue;
        this.park(world, free.pop()!, s);
        if (--room <= 0) return;
      }
    }
  }

  /** Whether any place of a street can be near enough. */
  private mayReach(world: ECSWorld, e: CityRoadEdge, player: { x: number; z: number }): boolean {
    const { nodes } = world.requireResource(CityResource).city.roadGraph;
    const [a, b] = [nodes[e.a], nodes[e.b]];
    return flatLength((a.x + b.x) / 2 - player.x, (a.z + b.z) / 2 - player.z) < RULES.fillM / RULES.ahead.counts + flatLength(a.x - b.x, a.z - b.z) / 2;
  }

  private taken(world: ECSWorld, s: CurbSpot): boolean {
    const near = (p: { x: number; z: number }, m: number): boolean => flatLength(p.x - s.x, p.z - s.z) < m;
    if (this.ownRace && (near(this.ownRace.spawn, RULES.startM) || this.ownRace.checkpoints.some((c) => near(c, RULES.missionM)))) return true;
    for (const id of world.query(KinematicBodyComponent, ActiveComponent)) {
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      const { x, z } = world.requireComponent(id, KinematicBodyComponent).body.position;
      const clearM = world.getComponent(id, ParkedCarComponent)?.parked ? TAKEN_M : DRIVER_CLEAR_M;
      if ((x - s.x) ** 2 + (z - s.z) ** 2 < clearM ** 2) return true;
    }
    return false;
  }

  private park(world: ECSWorld, { id, parked, kin, active }: Car, s: CurbSpot): void {
    this.traffic.letGoOfPhysics(kin);
    world.requireComponent(id, SteeringComponent).stop();
    const { body } = kin;
    vec3.set(body.position, s.x, body.rideHeight ?? 0.65, s.z);
    vec3.set(body.velocity, 0, 0, 0);
    body.headingRad = s.headingRad;
    body.stunTimer = 0;
    kin.capturePrev();
    Object.assign(parked, { parked: true, x: s.x, z: s.z, rank: s.rank, leavingSec: -1, knocked: false, alarmSec: 0 });
    const route = world.requireComponent(id, RouteFollowerComponent);
    Object.assign(route, { currentNodeId: s.from, targetNodeId: s.to, prevNodeId: -1 });
    route.goOnTo(-1);
    route.laneOffset = this.traffic.laneOf(world.requireResource(CityResource).city, id, route);
    world.requireComponent(id, TrafficBrainComponent).startOver();
    // How far it is from its lane: it drives over to it when it leaves.
    world.requireComponent(id, TrafficBrainComponent).yieldOffset = s.rightM - route.laneOffset;
    active.active = true;
  }

  /** Every now and then somebody drives off, where the player can see it but is never cut up by it. */
  private letLeave(world: ECSWorld, player: PlayerVehicleComponent['vehicle'], dt: number): void {
    for (const c of this.cars) {
      const { parked } = c;
      if (!c.active.active || !parked.parked || parked.leavingSec < 0) continue;
      parked.leavingSec = Math.max(0, parked.leavingSec - dt);
      if (parked.leavingSec > 0) return;
      // Somebody comes along: it waits, still signaling.
      if (!this.mayLeave(world, c, player)) {
        parked.leavingSec = WAIT_SEC;
        return;
      }
      parked.parked = false;
      return;
    }
    this.nextLeaveSec -= dt;
    if (this.nextLeaveSec > 0) return;
    const [lo, hi] = RULES.leave.everySec;
    this.nextLeaveSec = lo + this.random() * (hi - lo);
    const start = Math.floor(this.random() * this.cars.length);
    for (let k = 0; k < this.cars.length; k++) {
      const c = this.cars[(start + k) % this.cars.length];
      if (!c.active.active || !c.parked.parked || c.parked.knocked || !this.mayLeave(world, c, player)) continue;
      c.parked.leavingSec = RULES.leave.signalSec;
      return;
    }
  }

  /** Whether one can pull out: the player not near, no chase about, the lane beside it free and nobody right ahead at the curb. */
  private mayLeave(world: ECSWorld, { id, kin }: Car, player: PlayerVehicleComponent['vehicle']): boolean {
    const { playerM, withinM, policeM, behindM, aheadM } = RULES.leave;
    const { body } = kin;
    const { x, z } = body.position;
    const toPlayer = flatLength(player.position.x - x, player.position.z - z);
    if (toPlayer < playerM || toPlayer > withinM) return false;
    const { laneOffset } = world.requireComponent(id, RouteFollowerComponent);
    const over = world.requireComponent(id, TrafficBrainComponent).yieldOffset;
    // Only into the lane right beside it.
    if (Math.sign(over) !== Math.sign(laneOffset)) return false;
    const [fx, fz] = [-Math.sin(body.headingRad), -Math.cos(body.headingRad)];
    const inWay = (ox: number, oz: number, vx: number, vz: number): boolean => {
      const along = (ox - x) * fx + (oz - z) * fz;
      const right = -(ox - x) * fz + (oz - z) * fx;
      // One that comes fast needs more room behind.
      const behind = Math.max(behindM, (vx * fx + vz * fz) * APPROACH_SEC);
      return along > -behind && along < aheadM && right > Math.min(0, -over) - LANE_HALF_M && right < Math.max(0, -over) + LANE_HALF_M;
    };
    if (inWay(player.position.x, player.position.z, player.velocity.x, player.velocity.z)) return false;
    for (const other of world.query(KinematicBodyComponent, ActiveComponent)) {
      if (other === id || !world.requireComponent(other, ActiveComponent).active) continue;
      const { position: p, velocity: v } = world.requireComponent(other, KinematicBodyComponent).body;
      if (inWay(p.x, p.z, v.x, v.z)) return false;
      const cop = world.getComponent(other, PoliceBrainComponent);
      if (cop && (cop.chasing || cop.roadblock) && flatLength(p.x - x, p.z - z) < policeM) return false;
    }
    return true;
  }
}

/** One whose lane is not free looks again after this, s. */
const WAIT_SEC = 0.5;
/** Nobody who drives comes past within this, s. */
const APPROACH_SEC = 4;

/** Takes the parked cars within `m` of a place away, for something that is put there out of sight. */
export function clearCurb(world: ECSWorld, x: number, z: number, m: number): void {
  for (const id of world.query(ParkedCarComponent, KinematicBodyComponent, ActiveComponent)) {
    const { position } = world.requireComponent(id, KinematicBodyComponent).body;
    if (world.requireComponent(id, ParkedCarComponent).parked && flatLength(position.x - x, position.z - z) < m) world.requireComponent(id, ActiveComponent).active = false;
  }
}
