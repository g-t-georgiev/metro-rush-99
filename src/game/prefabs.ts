import { ECSWorld, EntityId } from '@metro/shared';
import {
  ActiveComponent,
  EngineSoundComponent,
  KinematicBodyComponent,
  PedestrianBrainComponent,
  PoliceBrainComponent,
  RenderableComponent,
  RivalBrainComponent,
  RouteFollowerComponent,
  ShadowCasterComponent,
  SteeringComponent,
  TrafficBrainComponent,
} from '../ecs/components';
import { mat4, vec3 } from '../engine/math';
import { createVehicleBodyMesh, createWheelMesh, MeshData, mergeMeshes, WheelLayout } from '../engine/mesh';
import { AgentPhysicsBody, RaycastVehicle, restRideHeight, vehicleConfigFromSpec } from '../engine/physics';
import type { GPUMesh, RenderItem } from '../engine/renderer';
import { CityRoadGraph } from './cityBake';
import { cityCrosswalks, CROSSING_SPEED } from './crosswalks';
import type { ResolvedPopulation } from './content/population';
import { VehicleArchetypeId, VehicleArchetypeSpec } from './vehicles';

type RGBA = [number, number, number, number];

/** Junctions cars can spawn at: closed ones (no links) are skipped. */
/** Where cars start: open junctions on the street (a car put down on a freeway would drop to the street below). */
function openNodes(roadGraph: CityRoadGraph): CityRoadGraph['nodes'] {
  return roadGraph.nodes.filter((n) => n.neighbors.length > 0 && (n.y ?? 0) < 0.3);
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

/**
 * One-draw mesh for an AI car: its body plus four wheels where the player's
 * car carries them at rest (AI cars ride at `restRideHeight`, wheels touching
 * the ground). The wheels don't spin or steer; AI cars are seen from a distance.
 */
/** Where a car's wheels sit under its body, for the body mesh's arches. */
export function wheelLayoutOf(spec: VehicleArchetypeSpec): WheelLayout {
  return {
    trackX: spec.wheelTrackX,
    frontZ: spec.wheelBaseFrontZ,
    rearZ: spec.wheelBaseRearZ,
    radius: spec.wheelRadius,
    centerY: spec.wheelRadius - restRideHeight(spec),
  };
}

export function createAgentVehicleMesh(spec: VehicleArchetypeSpec): MeshData {
  const wheel = createWheelMesh(spec.wheelRadius, spec.wheelWidth);
  const y = spec.wheelRadius - restRideHeight(spec);
  const wheelAt = (x: number, z: number) => ({ mesh: wheel, offset: { x, y, z }, flipY: x < 0 });
  return mergeMeshes([
    { mesh: createVehicleBodyMesh(spec.bodyStyle, spec.primaryColor, wheelLayoutOf(spec)), offset: { x: 0, y: 0, z: 0 } },
    wheelAt(-spec.wheelTrackX, spec.wheelBaseFrontZ),
    wheelAt(spec.wheelTrackX, spec.wheelBaseFrontZ),
    wheelAt(-spec.wheelTrackX, spec.wheelBaseRearZ),
    wheelAt(spec.wheelTrackX, spec.wheelBaseRearZ),
  ]);
}

/* ------------------------------------------------------------------ */
/* Assembly                                                            */
/* ------------------------------------------------------------------ */

export interface EntityFactoryAssets {
  /** AI car meshes: body with its four wheels baked in (`createAgentVehicleMesh`). */
  vehicleMeshes: ReadonlyMap<VehicleArchetypeId, GPUMesh>;
  shadowMesh: GPUMesh;
  /** One pedestrian mesh per shirt colour (`#rrggbb`), see `populationShirts`. */
  pedestrianMeshes: ReadonlyMap<string, GPUMesh>;
  whiteTexture: WebGLTexture;
}

/**
 * Builds AI entities from a level's resolved population by composing data components.
 * Systems pick entities up by the components they carry; nothing here knows
 * about behaviour.
 */
export class EntityFactory {
  constructor(
    private readonly ecs: ECSWorld,
    /** Meshes to draw the entities with; null for a headless simulation (the game server, tests). */
    private readonly assets: EntityFactoryAssets | null,
    private readonly population: ResolvedPopulation,
  ) {}

  public spawnAll(roadGraph: CityRoadGraph): void {
    this.spawnTraffic(roadGraph);
    this.spawnPolice(roadGraph);
    this.spawnRivals();
    this.spawnPedestrians();
    this.spawnCrosswalkPedestrians(roadGraph);
  }

  public spawnTraffic(roadGraph: CityRoadGraph): EntityId[] {
    const nodes = openNodes(roadGraph);
    const ids: EntityId[] = [];
    if (nodes.length === 0) return ids;
    this.population.traffic.forEach(({ spec, cruiseSpeedMs }, i) => {
      const node = nodes[(i * 2 + 1) % nodes.length];
      const eid = this.ecs.createEntity();
      this.addVehicleParts(eid, {
        body: makeBody(
          node.x + 4.2,
          restRideHeight(spec),
          node.z + 4.2,
          spec.mass,
          Math.max(1.4, (spec.halfLength + spec.halfWidth) * 0.52),
        ),
        spec,
        tint: [1, 1, 1, 1],
        reflectStrength: 0.25,
        shadowAlpha: 0.5,
        shadow: vehicleShadow(spec),
        active: true,
      });
      this.ecs
        .addComponent(eid, RouteFollowerComponent, new RouteFollowerComponent(node.id, node.neighbors[0] ?? 0))
        .addComponent(eid, TrafficBrainComponent, new TrafficBrainComponent(spec.id, cruiseSpeedMs, hornPitch(spec)));
      ids.push(eid);
    });
    return ids;
  }

  public spawnPolice(roadGraph: CityRoadGraph): EntityId[] {
    const nodes = openNodes(roadGraph);
    const ids: EntityId[] = [];
    if (nodes.length === 0) return ids;
    this.population.police.forEach((spec, i) => {
      const node = nodes[(i * 7 + 3) % nodes.length];
      const eid = this.ecs.createEntity();
      this.addVehicleParts(eid, {
        body: makeBody(node.x - 4, restRideHeight(spec), node.z - 4, spec.mass, POLICE_RADIUS),
        spec,
        tint: [1, 1, 1, 1],
        reflectStrength: 0.35,
        shadowAlpha: 0.55,
        shadow: vehicleShadow(spec),
        active: true,
      });
      this.ecs
        .addComponent(eid, RouteFollowerComponent, new RouteFollowerComponent(node.id, node.neighbors[0] ?? 0))
        .addComponent(eid, PoliceBrainComponent, new PoliceBrainComponent());
      ids.push(eid);
    });
    return ids;
  }

  /** Rivals start parked and inactive; a race mission switches them on. */
  public spawnRivals(): EntityId[] {
    return this.population.rivals.map(({ name, spec, speedMs }) => {
      const eid = this.ecs.createEntity();
      this.addVehicleParts(eid, {
        body: makeBody(-30, restRideHeight(spec), 60, spec.mass, RIVAL_RADIUS),
        spec,
        tint: [1, 1, 1, 1],
        reflectStrength: 0.4,
        shadowAlpha: 0.55,
        shadow: vehicleShadow(spec),
        active: false,
      });
      this.ecs.addComponent(eid, RivalBrainComponent, new RivalBrainComponent(name, speedMs));
      return eid;
    });
  }

  public spawnPedestrians(): EntityId[] {
    return this.population.walkers.map(({ path: [ax, az, bx, bz], shirt, speedMs }) =>
      this.addPedestrian(shirt, new PedestrianBrainComponent({ x: ax, y: 0, z: az }, { x: bx, y: 0, z: bz }, speedMs)),
    );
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
      ids.push(this.addPedestrian(crossers[i].shirt, brain));
    }
    return ids;
  }

  private addPedestrian(shirt: string, brain: PedestrianBrainComponent): EntityId {
    const eid = this.ecs.createEntity();
    this.ecs.addComponent(eid, PedestrianBrainComponent, brain);
    if (!this.assets) return eid;
    const mesh = this.assets.pedestrianMeshes.get(shirt);
    if (!mesh) throw new Error(`No pedestrian mesh uploaded for shirt ${shirt}`);
    const item: RenderItem = {
      mesh,
      texture: this.assets.whiteTexture,
      worldMatrix: mat4.create(),
      tint: [1, 1, 1, 1],
      boundingCenter: vec3.create(brain.position.x, 0.8, brain.position.z),
      boundingScale: 1.5,
    };
    this.ecs.addComponent(eid, RenderableComponent, new RenderableComponent([item]));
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
    },
  ): void {
    const { body } = parts;
    // The same car physics as the player's: the AI drives it with inputs (aiDriver.ts).
    const vehicle = new RaycastVehicle(body.position.x, body.position.y, body.position.z, body.headingRad, vehicleConfigFromSpec(parts.spec));
    this.ecs
      .addComponent(eid, KinematicBodyComponent, new KinematicBodyComponent(body, vehicle))
      .addComponent(eid, SteeringComponent, new SteeringComponent())
      .addComponent(eid, ActiveComponent, new ActiveComponent(parts.active));
    if (!this.assets) return;
    const mesh = this.assets.vehicleMeshes.get(parts.spec.id);
    if (!mesh) throw new Error(`No vehicle mesh uploaded for ${parts.spec.id}`);
    const item: RenderItem = {
      mesh,
      texture: this.assets.whiteTexture,
      worldMatrix: mat4.create(),
      tint: parts.tint,
      boundingCenter: vec3.clone(body.position),
      boundingScale: 2.8,
      reflectStrength: parts.reflectStrength,
    };
    const shadowItem: RenderItem = {
      mesh: this.assets.shadowMesh,
      texture: this.assets.whiteTexture,
      worldMatrix: mat4.create(),
      tint: [0.25, 0.25, 0.3, parts.shadowAlpha],
      boundingCenter: vec3.create(body.position.x, 0.05, body.position.z),
      boundingScale: 3.0,
      castShadow: false,
    };
    this.ecs
      .addComponent(eid, RenderableComponent, new RenderableComponent([item]))
      .addComponent(eid, ShadowCasterComponent, new ShadowCasterComponent(shadowItem, parts.shadow.width, parts.shadow.length))
      .addComponent(eid, EngineSoundComponent, new EngineSoundComponent(parts.spec.engineSound));
  }
}

function makeBody(x: number, y: number, z: number, mass: number, radius: number): AgentPhysicsBody {
  return {
    position: vec3.create(x, y, z),
    velocity: vec3.create(),
    mass,
    radius,
    stunTimer: 0,
    headingRad: 0,
    rideHeight: y,
  };
}
