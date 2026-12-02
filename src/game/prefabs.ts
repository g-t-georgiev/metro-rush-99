import { ECSWorld, EntityId } from '@metro/shared';
import {
  ActiveComponent,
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
import { createVehicleBodyMesh, createWheelMesh, MeshData, mergeMeshes, RGB } from '../engine/mesh';
import { AgentPhysicsBody, restRideHeight } from '../engine/physics';
import { GPUMesh, RenderItem } from '../engine/renderer';
import { CityRoadGraph } from './cityBuilder';
import { cityCrosswalks, CROSSING_SPEED } from './crosswalks';
import { getVehicleArchetype, VehicleArchetypeId, VehicleArchetypeSpec } from './vehicles';

type RGBA = [number, number, number, number];

/** Junctions cars can spawn at: closed ones (no links) are skipped. */
function openNodes(roadGraph: CityRoadGraph): CityRoadGraph['nodes'] {
  return roadGraph.nodes.filter((n) => n.neighbors.length > 0);
}

/* ------------------------------------------------------------------ */
/* Prefab data: what spawns, kept apart from how it is assembled.      */
/* ------------------------------------------------------------------ */

export interface TrafficPrefab {
  archetype: VehicleArchetypeId;
  tint: RGB;
  mass: number;
  cruiseSpeed: number;
  shadow: { width: number; length: number };
}

const CAR_SHADOW = { width: 2.3, length: 4.6 };

/** Civilian cars cycle through this pool. */
export const TRAFFIC_POOL: readonly TrafficPrefab[] = [
  { archetype: 'buggy98', tint: [0.32, 0.72, 0.92], mass: 1100, cruiseSpeed: 15, shadow: CAR_SHADOW },
  { archetype: 'kestrel_gt', tint: [0.85, 0.86, 0.88], mass: 1450, cruiseSpeed: 17, shadow: CAR_SHADOW },
  { archetype: 'buggy98', tint: [0.92, 0.45, 0.25], mass: 1100, cruiseSpeed: 14, shadow: CAR_SHADOW },
  { archetype: 'marquis_coupe', tint: [0.46, 0.2, 0.36], mass: 1820, cruiseSpeed: 15, shadow: { width: 2.4, length: 5.2 } },
  { archetype: 'bison_hd', tint: [0.78, 0.62, 0.38], mass: 2600, cruiseSpeed: 14, shadow: { width: 2.5, length: 5.4 } },
  { archetype: 'metro_bus', tint: [0.22, 0.65, 0.48], mass: 7800, cruiseSpeed: 12, shadow: { width: 3.0, length: 9.4 } },
  { archetype: 'hauler_c120', tint: [0.68, 0.25, 0.3], mass: 9200, cruiseSpeed: 13, shadow: { width: 3.0, length: 7.0 } },
];
export const TRAFFIC_COUNT = 18;

export const POLICE_PREFAB = {
  archetype: 'interceptor_gt' as VehicleArchetypeId,
  count: 4,
  radius: 1.75,
  shadow: { width: 2.3, length: 4.7 },
};

export interface RivalPrefab {
  name: string;
  archetype: VehicleArchetypeId;
  tint: RGBA;
  baseSpeed: number;
}

export const RIVAL_PREFABS: readonly RivalPrefab[] = [
  { name: 'Viper Blue', archetype: 'apex_roadster', tint: [0.2, 0.75, 1.0, 1], baseSpeed: 41 },
  { name: 'Solaris Gold', archetype: 'kestrel_gt', tint: [1.0, 0.78, 0.16, 1], baseSpeed: 39 },
  { name: 'Volt Green', archetype: 'buggy98', tint: [0.25, 0.92, 0.45, 1], baseSpeed: 37 },
];

export const PEDESTRIAN_SHIRTS: readonly RGB[] = [
  [0.24, 0.58, 0.94],
  [0.95, 0.42, 0.22],
  [0.28, 0.78, 0.44],
  [0.94, 0.78, 0.22],
];

/** Sidewalk segments pedestrians pace back and forth on: [ax, az, bx, bz]. */
export const PEDESTRIAN_ROUTES: ReadonlyArray<readonly [number, number, number, number]> = [
  // Downtown sidewalks
  [-140, -140, -140, -100],
  [-100, -140, -60, -140],
  [-50, -100, -50, -50],
  [-190, -100, -190, -50],
  [-140, 40, -100, 40],
  // Central Park paths
  [12, 20, 102, 20],
  [12, 100, 102, 100],
  [25, 15, 25, 105],
  [92, 15, 92, 105],
  [42, 42, 74, 78],
  // Civic Plaza & Harbor walkways
  [-145, 130, -95, 130],
  [-145, 175, -95, 175],
  [238, 25, 238, 95],
  [238, -100, 238, -50],
];
export const PEDESTRIAN_COUNT = 26;
/** Pedestrians who walk back and forth over a crosswalk at a signalised junction. */
export const CROSSWALK_PEDESTRIAN_COUNT = 8;

/**
 * One-draw mesh for an AI car: its body plus four wheels where the player's
 * car carries them at rest (AI cars ride at `restRideHeight`, wheels touching
 * the ground). The wheels don't spin or steer; AI cars are seen from a distance.
 */
export function createAgentVehicleMesh(spec: VehicleArchetypeSpec): MeshData {
  const wheel = createWheelMesh(spec.wheelRadius, spec.wheelWidth);
  const y = spec.wheelRadius - restRideHeight(spec);
  const wheelAt = (x: number, z: number) => ({ mesh: wheel, offset: { x, y, z }, flipY: x < 0 });
  return mergeMeshes([
    { mesh: createVehicleBodyMesh(spec.bodyStyle, spec.primaryColor), offset: { x: 0, y: 0, z: 0 } },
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
  /** One mesh per entry of PEDESTRIAN_SHIRTS. */
  pedestrianMeshes: readonly GPUMesh[];
  whiteTexture: WebGLTexture;
}

/**
 * Builds AI entities from the prefab tables by composing data components.
 * Systems pick entities up by the components they carry; nothing here knows
 * about behaviour.
 */
export class EntityFactory {
  constructor(
    private readonly ecs: ECSWorld,
    private readonly assets: EntityFactoryAssets,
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
    for (let i = 0; i < TRAFFIC_COUNT; i++) {
      const node = nodes[(i * 2 + 1) % nodes.length];
      const prefab = TRAFFIC_POOL[i % TRAFFIC_POOL.length];
      const spec = getVehicleArchetype(prefab.archetype);
      const eid = this.ecs.createEntity();
      this.addVehicleParts(eid, {
        body: makeBody(
          node.x + 4.2,
          restRideHeight(spec),
          node.z + 4.2,
          prefab.mass,
          Math.max(1.4, (spec.halfLength + spec.halfWidth) * 0.52),
        ),
        mesh: this.mesh(prefab.archetype),
        tint: [prefab.tint[0], prefab.tint[1], prefab.tint[2], 1],
        reflectStrength: 0.25,
        shadowAlpha: 0.5,
        shadow: prefab.shadow,
        active: true,
      });
      this.ecs
        .addComponent(eid, RouteFollowerComponent, new RouteFollowerComponent(node.id, node.neighbors[0] ?? 0))
        .addComponent(eid, TrafficBrainComponent, new TrafficBrainComponent(prefab.archetype, prefab.cruiseSpeed));
      ids.push(eid);
    }
    return ids;
  }

  public spawnPolice(roadGraph: CityRoadGraph): EntityId[] {
    const nodes = openNodes(roadGraph);
    const ids: EntityId[] = [];
    if (nodes.length === 0) return ids;
    const spec = getVehicleArchetype(POLICE_PREFAB.archetype);
    for (let i = 0; i < POLICE_PREFAB.count; i++) {
      const node = nodes[(i * 7 + 3) % nodes.length];
      const eid = this.ecs.createEntity();
      this.addVehicleParts(eid, {
        body: makeBody(node.x - 4, restRideHeight(spec), node.z - 4, spec.mass, POLICE_PREFAB.radius),
        mesh: this.mesh(POLICE_PREFAB.archetype),
        tint: [1, 1, 1, 1],
        reflectStrength: 0.35,
        shadowAlpha: 0.55,
        shadow: POLICE_PREFAB.shadow,
        active: true,
      });
      this.ecs
        .addComponent(eid, RouteFollowerComponent, new RouteFollowerComponent(node.id, node.neighbors[0] ?? 0))
        .addComponent(eid, PoliceBrainComponent, new PoliceBrainComponent());
      ids.push(eid);
    }
    return ids;
  }

  /** Rivals start parked and inactive; a race mission switches them on. */
  public spawnRivals(): EntityId[] {
    return RIVAL_PREFABS.map((prefab) => {
      const spec = getVehicleArchetype(prefab.archetype);
      const eid = this.ecs.createEntity();
      this.addVehicleParts(eid, {
        body: makeBody(-30, restRideHeight(spec), 60, spec.mass, 1.7),
        mesh: this.mesh(prefab.archetype),
        tint: prefab.tint,
        reflectStrength: 0.4,
        shadowAlpha: 0.55,
        shadow: CAR_SHADOW,
        active: false,
      });
      this.ecs.addComponent(eid, RivalBrainComponent, new RivalBrainComponent(prefab.name, prefab.baseSpeed));
      return eid;
    });
  }

  public spawnPedestrians(): EntityId[] {
    const ids: EntityId[] = [];
    const routes = PEDESTRIAN_ROUTES;
    for (let i = 0; i < PEDESTRIAN_COUNT; i++) {
      const r = routes[i % routes.length];
      const offset = i >= routes.length ? 3.5 : 0;
      const brain = new PedestrianBrainComponent(
        { x: r[0] + offset, y: 0, z: r[1] + offset },
        { x: r[2] + offset, y: 0, z: r[3] + offset },
        1.4 + (i % 4) * 0.25,
      );
      ids.push(this.addPedestrian(i, brain));
    }
    return ids;
  }

  /** Spreads crossers over the city's crosswalks, one crosswalk each. */
  public spawnCrosswalkPedestrians(roadGraph: CityRoadGraph): EntityId[] {
    const ids: EntityId[] = [];
    const crosswalks = roadGraph.crosswalks ?? cityCrosswalks(roadGraph.nodes);
    if (crosswalks.length === 0) return ids;
    const count = Math.min(CROSSWALK_PEDESTRIAN_COUNT, crosswalks.length);
    for (let i = 0; i < count; i++) {
      const { node, span } = crosswalks[Math.floor((i * crosswalks.length) / count + 1) % crosswalks.length];
      const brain = new PedestrianBrainComponent(
        { x: span.a.x, y: 0, z: span.a.z },
        { x: span.b.x, y: 0, z: span.b.z },
        CROSSING_SPEED,
      );
      brain.crossing = { node, span };
      ids.push(this.addPedestrian(PEDESTRIAN_COUNT + i, brain));
    }
    return ids;
  }

  private addPedestrian(index: number, brain: PedestrianBrainComponent): EntityId {
    const eid = this.ecs.createEntity();
    const item: RenderItem = {
      mesh: this.assets.pedestrianMeshes[index % this.assets.pedestrianMeshes.length],
      texture: this.assets.whiteTexture,
      worldMatrix: mat4.create(),
      tint: [1, 1, 1, 1],
      boundingCenter: vec3.create(brain.position.x, 0.8, brain.position.z),
      boundingScale: 1.5,
    };
    this.ecs
      .addComponent(eid, RenderableComponent, new RenderableComponent([item]))
      .addComponent(eid, PedestrianBrainComponent, brain);
    return eid;
  }

  private mesh(archetype: VehicleArchetypeId): GPUMesh {
    const mesh = this.assets.vehicleMeshes.get(archetype);
    if (!mesh) throw new Error(`No vehicle mesh uploaded for ${archetype}`);
    return mesh;
  }

  private addVehicleParts(
    eid: EntityId,
    parts: {
      body: AgentPhysicsBody;
      mesh: GPUMesh;
      tint: RGBA;
      reflectStrength: number;
      shadowAlpha: number;
      shadow: { width: number; length: number };
      active: boolean;
    },
  ): void {
    const { body } = parts;
    const item: RenderItem = {
      mesh: parts.mesh,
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
    };
    this.ecs
      .addComponent(eid, KinematicBodyComponent, new KinematicBodyComponent(body))
      .addComponent(eid, RenderableComponent, new RenderableComponent([item]))
      .addComponent(
        eid,
        ShadowCasterComponent,
        new ShadowCasterComponent(shadowItem, parts.shadow.width, parts.shadow.length),
      )
      .addComponent(eid, SteeringComponent, new SteeringComponent())
      .addComponent(eid, ActiveComponent, new ActiveComponent(parts.active));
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
  };
}
