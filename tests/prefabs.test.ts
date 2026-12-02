import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PedestrianBrainComponent,
  PoliceBrainComponent,
  RenderableComponent,
  RivalBrainComponent,
  RouteFollowerComponent,
  ShadowCasterComponent,
  TrafficBrainComponent,
} from '../src/ecs/components';
import type { GPUMesh } from '../src/engine/renderer';
import { buildRoadNodes, CityRoadGraph, MIDTOWN_AVENUES_X, MIDTOWN_STREETS_Z } from '../src/game/cityBuilder';
import {
  CROSSWALK_PEDESTRIAN_COUNT,
  EntityFactory,
  PEDESTRIAN_COUNT,
  PEDESTRIAN_SHIRTS,
  POLICE_PREFAB,
  RIVAL_PREFABS,
  TRAFFIC_COUNT,
  TRAFFIC_POOL,
} from '../src/game/prefabs';
import { isSignalized } from '../src/game/trafficRules';
import type { VehicleArchetypeId } from '../src/game/vehicles';

const fakeMesh = (): GPUMesh => ({}) as GPUMesh;

function makeFactory(ecs: ECSWorld): EntityFactory {
  const vehicleMeshes = new Map<VehicleArchetypeId, GPUMesh>();
  for (const p of TRAFFIC_POOL) vehicleMeshes.set(p.archetype, fakeMesh());
  for (const r of RIVAL_PREFABS) vehicleMeshes.set(r.archetype, fakeMesh());
  vehicleMeshes.set(POLICE_PREFAB.archetype, fakeMesh());
  return new EntityFactory(ecs, {
    vehicleMeshes,
    shadowMesh: fakeMesh(),
    pedestrianMeshes: PEDESTRIAN_SHIRTS.map(fakeMesh),
    whiteTexture: {} as WebGLTexture,
  });
}

const graph: CityRoadGraph = {
  nodes: Array.from({ length: 10 }, (_, i) => ({ id: i, x: i * 40, z: 0, neighbors: [(i + 1) % 10] })),
  loopWaypoints: [],
} as unknown as CityRoadGraph;

describe('EntityFactory', () => {
  test('spawns every prefab with the components its systems query for', () => {
    const ecs = new ECSWorld();
    makeFactory(ecs).spawnAll(graph);

    expect(ecs.query(TrafficBrainComponent, RouteFollowerComponent, KinematicBodyComponent, ActiveComponent)).toHaveLength(
      TRAFFIC_COUNT,
    );
    expect(ecs.query(PoliceBrainComponent, RouteFollowerComponent, KinematicBodyComponent, ActiveComponent)).toHaveLength(
      POLICE_PREFAB.count,
    );
    expect(ecs.query(RivalBrainComponent, KinematicBodyComponent, ActiveComponent)).toHaveLength(RIVAL_PREFABS.length);
    expect(ecs.query(PedestrianBrainComponent, RenderableComponent)).toHaveLength(PEDESTRIAN_COUNT);

    // Vehicles cast shadows, pedestrians don't.
    const casters = ecs.query(ShadowCasterComponent);
    expect(casters).toHaveLength(TRAFFIC_COUNT + POLICE_PREFAB.count + RIVAL_PREFABS.length);
  });

  test('crosswalk pedestrians stand on the curbs of signalised junctions', () => {
    const nodes = buildRoadNodes(MIDTOWN_AVENUES_X, MIDTOWN_STREETS_Z);
    const ecs = new ECSWorld();
    const ids = makeFactory(ecs).spawnCrosswalkPedestrians({ nodes, loopWaypoints: [] });
    expect(ids).toHaveLength(CROSSWALK_PEDESTRIAN_COUNT);
    for (const id of ids) {
      const ped = ecs.requireComponent(id, PedestrianBrainComponent);
      expect(ped.crossing).not.toBeNull();
      expect(isSignalized(ped.crossing!.node)).toBe(true);
      expect(ped.homeA.x).toBe(ped.crossing!.span.a.x);
      expect(ped.homeB.z).toBe(ped.crossing!.span.b.z);
    }
  });

  test('rivals start inactive, traffic and police start active', () => {
    const ecs = new ECSWorld();
    makeFactory(ecs).spawnAll(graph);
    for (const id of ecs.query(RivalBrainComponent)) {
      expect(ecs.requireComponent(id, ActiveComponent).active).toBe(false);
    }
    for (const id of ecs.query(TrafficBrainComponent)) {
      expect(ecs.requireComponent(id, ActiveComponent).active).toBe(true);
    }
  });

  test('buses get the long shadow from their prefab', () => {
    const ecs = new ECSWorld();
    makeFactory(ecs).spawnTraffic(graph);
    const bus = ecs
      .query(TrafficBrainComponent)
      .find((id) => ecs.requireComponent(id, TrafficBrainComponent).archetypeId === 'metro_bus');
    expect(bus).toBeDefined();
    expect(ecs.requireComponent(bus!, ShadowCasterComponent).scaleZ).toBe(9.4);
  });

  test('an empty road graph spawns no route followers', () => {
    const ecs = new ECSWorld();
    makeFactory(ecs).spawnAll({ nodes: [], loopWaypoints: [] } as unknown as CityRoadGraph);
    expect(ecs.query(RouteFollowerComponent)).toHaveLength(0);
    expect(ecs.query(RivalBrainComponent)).toHaveLength(RIVAL_PREFABS.length);
  });
});
