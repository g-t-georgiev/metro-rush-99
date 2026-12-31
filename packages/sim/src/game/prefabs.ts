import { isPatrolNode, isTrafficNode, patrolWays, trafficWays } from './oneWay';
import { ECSWorld, EntityId } from '@metro/shared';
import {
  ActiveComponent,
  HelicopterComponent,
  KinematicBodyComponent,
  PedestrianBrainComponent,
  PedestrianCompanionComponent,
  PoliceBrainComponent,
  RivalBrainComponent,
  SlipstreamComponent,
  RouteFollowerComponent,
  SteeringComponent,
  TailTargetComponent,
  ParkedCarComponent,
  TrafficBrainComponent,
} from '../ecs/components';
import { vec3 } from '../engine/math';
import { AgentPhysicsBody, RaycastVehicle, restRideHeight, vehicleConfigFromSpec } from '../engine/physics';
import { CityRoadGraph } from './cityBake';
import { cityCrosswalks, CROSSING_SPEED } from './crosswalks';
import { PEOPLE_TUNING } from './content/peopleTuning';
import type { PedestrianLook, ResolvedPopulation, TrafficSpawn } from './content/population';
import { DEFAULT_LANE_M, laneFor, lanePose, START_STREET_M } from './lanes';
import { buildEdgeLookup, roadEdgeKey } from './roadNetwork';
import { generateTrafficPlateCode, pickTrafficPaintTint } from './trafficBubble';
import type { VehicleArchetypeSpec } from './vehicles';

type RGBA = [number, number, number, number];

/** How far down its street a car starts, and how far from the next one. */
const START_ALONG_M = 14;
const START_CLEAR_M = 14;

/** Where cars start: open junctions on the street (a car put down on a freeway would drop to the street below). */
function openNodes(roadGraph: CityRoadGraph): CityRoadGraph['nodes'] {
  return roadGraph.nodes.filter((n) => isTrafficNode(n) && (n.y ?? 0) < 0.3);
}

/**
 * Where cars start: each in the lane of the longest street its junction leads
 * to, facing down it, past the junction, and clear of the cars before it.
 */
function laneStarts(roadGraph: CityRoadGraph, open: CityRoadGraph['nodes'], ways: (n: CityRoadGraph['nodes'][number]) => readonly number[]) {
  const { nodes, edges = [] } = roadGraph;
  const placed: Array<{ x: number; z: number }> = [];
  const lookup = buildEdgeLookup(edges);
  const inLane = (n: CityRoadGraph['nodes'][number], id: number) => {
    const length = (to: number) => Math.hypot(nodes[to].x - n.x, nodes[to].z - n.z);
    const street = ways(n).filter((to) => (nodes[to].y ?? 0) < 0.3);
    const to = [...(street.length > 0 ? street : ways(n))].sort((a, b) => length(b) - length(a))[0];
    const lane = laneFor(lookup.get(roadEdgeKey(n.id, to)), id, DEFAULT_LANE_M);
    return { from: n.id, to, ...lanePose(nodes, n.id, to, lane, Math.min(START_ALONG_M, length(to) * 0.5)) };
  };
  const good = (s: ReturnType<typeof inLane>) =>
    Math.hypot(nodes[s.to].x - nodes[s.from].x, nodes[s.to].z - nodes[s.from].z) >= START_STREET_M &&
    placed.every((p) => Math.hypot(p.x - s.x, p.z - s.z) >= START_CLEAR_M);
  return (id: number, first: number) => {
    let start = inLane(open[first % open.length], id);
    for (let k = 1; k < open.length && !good(start); k++) start = inLane(open[(first + k) % open.length], id);
    placed.push(start);
    return start;
  };
}

/**
 * Ground shadow footprint for a car: its body plus a small margin, so a bus
 * casts a long one and a buggy a short one.
 */
export function vehicleShadow(spec: VehicleArchetypeSpec): { width: number; length: number } {
  const round = (v: number) => Math.round(v * 100) / 100;
  return { width: round(spec.halfWidth * 2 + 0.4), length: round(spec.halfLength * 2 + 0.3) };
}

/** Collision radius for a police car: a touch wider than traffic, so roadblocks seal the street. */
const POLICE_RADIUS = 1.75;
const RIVAL_RADIUS = 1.7;
/** A crowd member's shuffle: this far, this slowly, then a stand of up to this long. */

/* ------------------------------------------------------------------ */
/* Assembly                                                            */
/* ------------------------------------------------------------------ */

/** How an AI car looks: the client turns it into render items (see agentVisuals.ts). */
export interface AgentVehicleLook {
  spec: VehicleArchetypeSpec;
  tint: RGBA;
  reflectStrength: number;
  shadowAlpha: number;
  shadow: { width: number; length: number };
}

/**
 * Adds what the client needs to draw and hear AI entities. The simulation
 * passes none when headless (the game server, tests, bots).
 */
export interface AgentDresser {
  dressVehicle(ecs: ECSWorld, eid: EntityId, body: AgentPhysicsBody, look: AgentVehicleLook): void;
  dressPedestrian(ecs: ECSWorld, eid: EntityId, look: PedestrianLook, brain: PedestrianBrainComponent): void;
  dressHelicopter(ecs: ECSWorld, eid: EntityId): void;
}

/**
 * Builds AI entities from a level's resolved population by composing data components.
 * Systems pick entities up by the components they carry; nothing here knows
 * about behaviour.
 */
export class EntityFactory {
  private patrolLanes: ReturnType<typeof laneStarts> | null = null;

  constructor(
    private readonly ecs: ECSWorld,
    /** Adds the entities' looks; null for a headless simulation (the game server, tests). */
    private readonly dresser: AgentDresser | null,
    private readonly population: ResolvedPopulation,
  ) {}

  public spawnAll(roadGraph: CityRoadGraph): void {
    this.spawnTraffic(roadGraph);
    this.spawnPolice(roadGraph);
    this.spawnRivals();
    this.spawnTailTargets();
    this.spawnPedestrians();
    this.spawnCrowds();
    this.spawnCrosswalkPedestrians(roadGraph);
    this.spawnPoliceReserve(roadGraph);
    this.spawnHelicopter();
    this.spawnParked(roadGraph);
  }

  /** One waits, switched off, for a chase hot enough. */
  public spawnHelicopter(): EntityId | null {
    if (this.population.police.length === 0) return null;
    const eid = this.ecs.createEntity();
    this.ecs.addComponent(eid, HelicopterComponent, new HelicopterComponent()).addComponent(eid, ActiveComponent, new ActiveComponent(false));
    this.dresser?.dressHelicopter(this.ecs, eid);
    return eid;
  }

  public spawnTraffic(roadGraph: CityRoadGraph): EntityId[] {
    const nodes = openNodes(roadGraph);
    const ids: EntityId[] = [];
    if (nodes.length === 0) return ids;
    const starts = laneStarts(roadGraph, nodes, trafficWays);
    this.population.traffic.forEach((spawn, i) => {
      const start = starts(i, i * 2 + 1);
      const eid = this.spawnTrafficCar(spawn, i, start.x, start.z, start.headingRad, true);
      this.ecs.addComponent(eid, RouteFollowerComponent, new RouteFollowerComponent(start.from, start.to));
      ids.push(eid);
    });
    return ids;
  }

  /** Cars for the curb, all put away: ParkedCarSystem has them stand where there is room. */
  public spawnParked(roadGraph: CityRoadGraph): EntityId[] {
    if (roadGraph.nodes.length === 0) return [];
    return this.population.parked.map((spawn, i) => {
      const eid = this.spawnTrafficCar(spawn, this.population.traffic.length + i, 0, 0, 0, false);
      this.ecs.addComponent(eid, RouteFollowerComponent, new RouteFollowerComponent(0, 0)).addComponent(eid, ParkedCarComponent, new ParkedCarComponent());
      return eid;
    });
  }

  private spawnTrafficCar({ spec, cruiseSpeedMs, profile, mood }: TrafficSpawn, i: number, x: number, z: number, headingRad: number, active: boolean): EntityId {
    const eid = this.ecs.createEntity();
    const tint: RGBA = spec.id === 'taxi' ? [1, 0.88, 0.25, 1] : spec.bodyStyle === 'bus' ? [1, 1, 1, 1] : pickTrafficPaintTint(i * 13 + spec.id.length);
    this.addVehicleParts(eid, {
      body: makeBody(x, restRideHeight(spec), z, spec.mass, Math.max(1.4, (spec.halfLength + spec.halfWidth) * 0.52), spec, headingRad),
      spec,
      tint,
      reflectStrength: 0.25,
      shadowAlpha: 0.5,
      shadow: vehicleShadow(spec),
      active,
      kinematicOnly: true,
    });
    const brain = new TrafficBrainComponent(spec.id, cruiseSpeedMs, profile, mood);
    brain.paintTint = tint;
    brain.plateCode = generateTrafficPlateCode(i + 17);
    this.ecs.addComponent(eid, TrafficBrainComponent, brain);
    return eid;
  }

  public spawnPolice(roadGraph: CityRoadGraph): EntityId[] {
    const ids: EntityId[] = [];
    const starts = this.patrolStarts(roadGraph);
    if (!starts) return ids;
    this.population.police.forEach((spec, i) => {
      const start = starts(i, i * 7 + 3);
      const eid = this.ecs.createEntity();
      this.addVehicleParts(eid, {
        body: makeBody(start.x, restRideHeight(spec), start.z, spec.mass, POLICE_RADIUS, spec, start.headingRad),
        spec,
        tint: [1, 1, 1, 1],
        reflectStrength: 0.35,
        shadowAlpha: 0.55,
        shadow: vehicleShadow(spec),
        active: true,
      });
      this.ecs
        .addComponent(eid, RouteFollowerComponent, new RouteFollowerComponent(start.from, start.to))
        .addComponent(eid, PoliceBrainComponent, new PoliceBrainComponent('', i + 1))
        .addComponent(eid, SlipstreamComponent, new SlipstreamComponent('police'));
      ids.push(eid);
    });
    return ids;
  }

  /** Where police cars start, one after the other; null in a city with no streets for them. */
  private patrolStarts(roadGraph: CityRoadGraph): ReturnType<typeof laneStarts> | null {
    if (this.patrolLanes) return this.patrolLanes;
    const nodes = openNodes(roadGraph).filter(isPatrolNode);
    return nodes.length === 0 ? null : (this.patrolLanes = laneStarts(roadGraph, nodes, patrolWays));
  }

  /** The special police cars wait switched off, each in a lane of its own; PoliceReserveSystem brings them. */
  public spawnPoliceReserve(roadGraph: CityRoadGraph): EntityId[] {
    const starts = this.patrolStarts(roadGraph);
    if (!starts) return [];
    return this.population.policeReserve.map((spec, k) => {
      const i = this.population.police.length + k;
      const start = starts(i, i * 7 + 3);
      const eid = this.ecs.createEntity();
      this.addVehicleParts(eid, {
        body: makeBody(start.x, restRideHeight(spec), start.z, spec.mass, POLICE_RADIUS, spec, start.headingRad),
        spec,
        tint: [1, 1, 1, 1],
        reflectStrength: 0.35,
        shadowAlpha: 0.55,
        shadow: vehicleShadow(spec),
        active: false,
      });
      this.ecs
        .addComponent(eid, RouteFollowerComponent, new RouteFollowerComponent(start.from, start.to))
        .addComponent(eid, PoliceBrainComponent, new PoliceBrainComponent(spec.id, i + 1))
        .addComponent(eid, SlipstreamComponent, new SlipstreamComponent('police'));
      return eid;
    });
  }

  /** Rivals start parked and inactive; a race mission switches them on. */
  public spawnRivals(): EntityId[] {
    return this.population.rivals.map(({ name, spec, speedMs, carClass, character, rank }) => {
      const eid = this.ecs.createEntity();
      this.addVehicleParts(eid, {
        body: makeBody(-30, restRideHeight(spec), 60, spec.mass, RIVAL_RADIUS, spec),
        spec,
        tint: [1, 1, 1, 1],
        reflectStrength: 0.4,
        shadowAlpha: 0.55,
        shadow: vehicleShadow(spec),
        active: false,
      });
      this.ecs
        .addComponent(eid, RivalBrainComponent, new RivalBrainComponent(name, speedMs, carClass, character, rank))
        .addComponent(eid, SlipstreamComponent, new SlipstreamComponent('racers'));
      return eid;
    });
  }

  /** Tail targets wait out of sight and inactive; their tail mission puts them on its start. */
  public spawnTailTargets(): EntityId[] {
    return this.population.tailTargets.map(({ runKey, spec }) => {
      const eid = this.ecs.createEntity();
      this.addVehicleParts(eid, {
        body: makeBody(-30, restRideHeight(spec), 60, spec.mass, RIVAL_RADIUS, spec),
        spec,
        tint: [1, 1, 1, 1],
        reflectStrength: 0.3,
        shadowAlpha: 0.55,
        shadow: vehicleShadow(spec),
        active: false,
      });
      this.ecs.addComponent(eid, TailTargetComponent, new TailTargetComponent(runKey));
      return eid;
    });
  }

  public spawnPedestrians(): EntityId[] {
    const { besideM, behindM } = PEOPLE_TUNING.groups;
    const ids: EntityId[] = [];
    for (const walker of this.population.walkers) {
      const [ax, az, bx, bz] = walker.path;
      const id = this.addPedestrian(walker, new PedestrianBrainComponent({ x: ax, y: 0, z: az }, { x: bx, y: 0, z: bz }, walker.speedMs));
      if (walker.with) {
        const { walker: first, order } = walker.with;
        // The first friend walks beside, the next ones behind the two of them.
        const [sideM, backM] = order === 1 ? [besideM, 0] : [besideM * (order % 2 === 0 ? 0 : 1), behindM * Math.floor(order / 2)];
        this.ecs.addComponent(id, PedestrianCompanionComponent, new PedestrianCompanionComponent(ids[first], order, sideM, backM));
      }
      ids.push(id);
    }
    return ids;
  }

  /** Crowds at landmarks: each person shuffles a step to the side and back, standing a while at each end. */
  public spawnCrowds(): EntityId[] {
    const { crowd } = PEOPLE_TUNING;
    return this.population.crowd.map((p, i) => {
      const dx = p.at.x - p.facing.x;
      const dz = p.at.z - p.facing.z;
      const len = Math.hypot(dx, dz) || 1;
      const step = crowd.stepM * (i % 2 === 0 ? 1 : -1);
      const brain = new PedestrianBrainComponent(
        { x: p.at.x, y: 0, z: p.at.z },
        { x: p.at.x - (dz / len) * step, y: 0, z: p.at.z + (dx / len) * step },
        crowd.speedMs,
      );
      brain.pauseMaxSec = crowd.pauseMaxSec;
      brain.pauseSeed = i * 7919 + 17;
      brain.pauseSec = 1 + (i % 5);
      brain.facing = p.facing;
      brain.headingRad = Math.atan2(dx, dz);
      brain.prevHeadingRad = brain.headingRad;
      return this.addPedestrian(p, brain);
    });
  }

  /** Spreads crossers over the city's crosswalks, one crosswalk each. */
  public spawnCrosswalkPedestrians(roadGraph: CityRoadGraph): EntityId[] {
    const ids: EntityId[] = [];
    const crosswalks = roadGraph.crosswalks ?? cityCrosswalks(roadGraph.nodes);
    if (crosswalks.length === 0) return ids;
    const crossers = this.population.crossers;
    const count = Math.min(crossers.length, crosswalks.length);
    for (let i = 0; i < count; i++) {
      const { node, span } = crosswalks[Math.floor((i * crosswalks.length) / count + 1) % crosswalks.length];
      const brain = new PedestrianBrainComponent(
        { x: span.a.x, y: 0, z: span.a.z },
        { x: span.b.x, y: 0, z: span.b.z },
        CROSSING_SPEED,
      );
      brain.crossing = { node, span };
      ids.push(this.addPedestrian(crossers[i], brain));
    }
    return ids;
  }

  private addPedestrian(look: PedestrianLook, brain: PedestrianBrainComponent): EntityId {
    const eid = this.ecs.createEntity();
    brain.voice = look.voice ?? null;
    this.ecs.addComponent(eid, PedestrianBrainComponent, brain).addComponent(eid, ActiveComponent, new ActiveComponent(true));
    this.dresser?.dressPedestrian(this.ecs, eid, look, brain);
    return eid;
  }

  private addVehicleParts(
    eid: EntityId,
    parts: {
      body: AgentPhysicsBody;
      spec: VehicleArchetypeSpec;
      tint: RGBA;
      reflectStrength: number;
      shadowAlpha: number;
      shadow: { width: number; length: number };
      active: boolean;
      kinematicOnly?: boolean;
    },
  ): void {
    const { body } = parts;
    // Civilian traffic starts in lightweight kinematic mode and borrows a RaycastVehicle on collision.
    const vehicle = parts.kinematicOnly
      ? null
      : new RaycastVehicle(body.position.x, body.position.y, body.position.z, body.headingRad, vehicleConfigFromSpec(parts.spec));
    this.ecs
      .addComponent(eid, KinematicBodyComponent, new KinematicBodyComponent(body, vehicle))
      .addComponent(eid, SteeringComponent, new SteeringComponent())
      .addComponent(eid, ActiveComponent, new ActiveComponent(parts.active));
    this.dresser?.dressVehicle(this.ecs, eid, body, parts);
  }
}

function makeBody(
  x: number,
  y: number,
  z: number,
  mass: number,
  radius: number,
  spec: Pick<VehicleArchetypeSpec, 'halfWidth' | 'halfLength'>,
  headingRad = 0,
): AgentPhysicsBody {
  return {
    position: vec3.create(x, y, z),
    velocity: vec3.create(),
    mass,
    radius,
    halfWidth: spec.halfWidth * 0.95,
    halfLength: spec.halfLength * 0.95,
    stunTimer: 0,
    headingRad,
    rideHeight: y,
  };
}
