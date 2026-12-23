import { isPatrolNode, isTrafficNode, patrolWays, trafficWays } from './oneWay';
import { ECSWorld, EntityId } from '@metro/shared';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PedestrianBrainComponent,
  PoliceBrainComponent,
  RivalBrainComponent,
  RouteFollowerComponent,
  SteeringComponent,
  TailTargetComponent,
  TrafficBrainComponent,
} from '../ecs/components';
import { vec3 } from '../engine/math';
import { AgentPhysicsBody, RaycastVehicle, restRideHeight, vehicleConfigFromSpec } from '../engine/physics';
import { CityRoadGraph } from './cityBake';
import { cityCrosswalks, CROSSING_SPEED } from './crosswalks';
import type { PedestrianLook, ResolvedPopulation } from './content/population';
import { generateTrafficPlateCode, pickTrafficPaintTint } from './trafficBubble';
import type { VehicleArchetypeSpec } from './vehicles';

type RGBA = [number, number, number, number];

/** Junctions cars can spawn at: closed ones (no links) are skipped. */
/** Where cars start: open junctions on the street (a car put down on a freeway would drop to the street below). */
function openNodes(roadGraph: CityRoadGraph): CityRoadGraph['nodes'] {
  return roadGraph.nodes.filter((n) => isTrafficNode(n) && (n.y ?? 0) < 0.3);
}

/**
 * Ground shadow footprint for a car: its body plus a small margin, so a bus
 * casts a long one and a buggy a short one.
 */
export function vehicleShadow(spec: VehicleArchetypeSpec): { width: number; length: number } {
  const round = (v: number) => Math.round(v * 100) / 100;
  return { width: round(spec.halfWidth * 2 + 0.4), length: round(spec.halfLength * 2 + 0.3) };
}

/** Horn pitch for a traffic car: buses honk low. */
function hornPitch(spec: VehicleArchetypeSpec): number {
  return spec.bodyStyle === 'bus' ? 0.72 : 1;
}

/** Collision radius for a police car: a touch wider than traffic, so roadblocks seal the street. */
const POLICE_RADIUS = 1.75;
const RIVAL_RADIUS = 1.7;
/** A crowd member's shuffle: this far, this slowly, then a stand of up to this long. */
const CROWD_STEP_M = 1.2;
const CROWD_SHUFFLE_SPEED = 0.6;
const CROWD_PAUSE_MAX_SEC = 7;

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
}

/**
 * Builds AI entities from a level's resolved population by composing data components.
 * Systems pick entities up by the components they carry; nothing here knows
 * about behaviour.
 */
export class EntityFactory {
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
  }

  public spawnTraffic(roadGraph: CityRoadGraph): EntityId[] {
    const nodes = openNodes(roadGraph);
    const ids: EntityId[] = [];
    if (nodes.length === 0) return ids;
    this.population.traffic.forEach(({ spec, cruiseSpeedMs }, i) => {
      const node = nodes[(i * 2 + 1) % nodes.length];
      const eid = this.ecs.createEntity();
      const tint =
        spec.id === 'taxi'
          ? ([1, 0.88, 0.25, 1] as RGBA)
          : spec.bodyStyle === 'bus'
            ? ([1, 1, 1, 1] as RGBA)
            : pickTrafficPaintTint(i * 13 + spec.id.length);
      this.addVehicleParts(eid, {
        body: makeBody(
          node.x + 4.2,
          restRideHeight(spec),
          node.z + 4.2,
          spec.mass,
          Math.max(1.4, (spec.halfLength + spec.halfWidth) * 0.52),
          spec,
        ),
        spec,
        tint,
        reflectStrength: 0.25,
        shadowAlpha: 0.5,
        shadow: vehicleShadow(spec),
        active: true,
        kinematicOnly: true,
      });
      const brain = new TrafficBrainComponent(spec.id, cruiseSpeedMs, hornPitch(spec));
      brain.paintTint = tint;
      brain.plateCode = generateTrafficPlateCode(i + 17);
      this.ecs
        .addComponent(eid, RouteFollowerComponent, new RouteFollowerComponent(node.id, trafficWays(node)[0] ?? 0))
        .addComponent(eid, TrafficBrainComponent, brain);
      ids.push(eid);
    });
    return ids;
  }

  public spawnPolice(roadGraph: CityRoadGraph): EntityId[] {
    const nodes = openNodes(roadGraph).filter(isPatrolNode);
    const ids: EntityId[] = [];
    if (nodes.length === 0) return ids;
    this.population.police.forEach((spec, i) => {
      const node = nodes[(i * 7 + 3) % nodes.length];
      const eid = this.ecs.createEntity();
      this.addVehicleParts(eid, {
        body: makeBody(node.x - 4, restRideHeight(spec), node.z - 4, spec.mass, POLICE_RADIUS, spec),
        spec,
        tint: [1, 1, 1, 1],
        reflectStrength: 0.35,
        shadowAlpha: 0.55,
        shadow: vehicleShadow(spec),
        active: true,
      });
      this.ecs
        .addComponent(eid, RouteFollowerComponent, new RouteFollowerComponent(node.id, patrolWays(node)[0] ?? 0))
        .addComponent(eid, PoliceBrainComponent, new PoliceBrainComponent());
      ids.push(eid);
    });
    return ids;
  }

  /** Rivals start parked and inactive; a race mission switches them on. */
  public spawnRivals(): EntityId[] {
    return this.population.rivals.map(({ name, spec, speedMs, carClass }) => {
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
      this.ecs.addComponent(eid, RivalBrainComponent, new RivalBrainComponent(name, speedMs, carClass));
      return eid;
    });
  }

  /** Tail targets wait out of sight and inactive; their tail mission puts them on its start. */
  public spawnTailTargets(): EntityId[] {
    return this.population.tailTargets.map(({ missionId, spec }) => {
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
      this.ecs.addComponent(eid, TailTargetComponent, new TailTargetComponent(missionId));
      return eid;
    });
  }

  public spawnPedestrians(): EntityId[] {
    return this.population.walkers.map((walker) => {
      const [ax, az, bx, bz] = walker.path;
      return this.addPedestrian(walker, new PedestrianBrainComponent({ x: ax, y: 0, z: az }, { x: bx, y: 0, z: bz }, walker.speedMs));
    });
  }

  /** Crowds at landmarks: each person shuffles a step to the side and back, standing a while at each end. */
  public spawnCrowds(): EntityId[] {
    return this.population.crowd.map((p, i) => {
      const dx = p.at.x - p.facing.x;
      const dz = p.at.z - p.facing.z;
      const len = Math.hypot(dx, dz) || 1;
      const step = CROWD_STEP_M * (i % 2 === 0 ? 1 : -1);
      const brain = new PedestrianBrainComponent(
        { x: p.at.x, y: 0, z: p.at.z },
        { x: p.at.x - (dz / len) * step, y: 0, z: p.at.z + (dx / len) * step },
        CROWD_SHUFFLE_SPEED,
      );
      brain.pauseMaxSec = CROWD_PAUSE_MAX_SEC;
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
    this.ecs.addComponent(eid, PedestrianBrainComponent, brain);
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
): AgentPhysicsBody {
  return {
    position: vec3.create(x, y, z),
    velocity: vec3.create(),
    mass,
    radius,
    halfWidth: spec.halfWidth * 0.95,
    halfLength: spec.halfLength * 0.95,
    stunTimer: 0,
    headingRad: 0,
    rideHeight: y,
  };
}
