import { describe, expect, test } from 'bun:test';
import type { PedestrianBuild } from '@metro/content';
import { ECSWorld } from '@metro/shared';
import {
  ActiveComponent,
  KinematicBodyComponent,
  ParkedCarComponent,
  PedestrianBrainComponent,
  PoliceBrainComponent,
  RivalBrainComponent,
  RouteFollowerComponent,
  TrafficBrainComponent,
} from '@metro/sim/ecs/components';
import { RenderableComponent, ShadowCasterComponent } from '../src/ecs/presentationComponents';
import type { GPUMesh } from '../src/engine/renderer';
import type { CityRoadGraph } from '../src/game/cityBuilder';
import { midtownRoadNodes } from './midtown';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { loadDefaultPopulation, populationBuilds, populationVehicles } from '@metro/sim/game/content/population';
import { createAgentDresser } from '../src/game/agentVisuals';
import { EntityFactory } from '@metro/sim/game/prefabs';
import { isSignalized } from '@metro/sim/game/trafficRules';
import type { VehicleArchetypeId } from '@metro/sim/game/vehicles';

const fakeMesh = (): GPUMesh => ({}) as GPUMesh;

const population = loadDefaultPopulation(GAME_CONTENT);
const PARKED_COUNT = population.parked.length;
const TRAFFIC_COUNT = population.traffic.length + PARKED_COUNT;
const RESERVE_COUNT = population.policeReserve.length;
const POLICE_COUNT = population.police.length + RESERVE_COUNT;
const RIVAL_COUNT = population.rivals.length;
const TAIL_COUNT = population.tailTargets.length;
const WALKER_COUNT = population.walkers.length + population.crowd.length;

function makeFactory(ecs: ECSWorld): EntityFactory {
  const vehicleMeshes = new Map<VehicleArchetypeId, GPUMesh>();
  for (const spec of populationVehicles(population)) vehicleMeshes.set(spec.id, fakeMesh());
  const pedestrianMeshes = new Map<PedestrianBuild, GPUMesh>();
  for (const build of populationBuilds(population)) pedestrianMeshes.set(build, fakeMesh());
  return new EntityFactory(
    ecs,
    createAgentDresser({ vehicleMeshes, shadowMesh: fakeMesh(), helicopterMeshes: [], pedestrianMeshes, whiteTexture: {} as WebGLTexture }),
    population,
  );
}

const graph: CityRoadGraph = {
  nodes: Array.from({ length: 10 }, (_, i) => ({ id: i, x: i * 40, z: 0, neighbors: [(i + 1) % 10] })),
} as unknown as CityRoadGraph;

describe('EntityFactory', () => {
  test('spawns every prefab with the components its systems query for', () => {
    const ecs = new ECSWorld();
    makeFactory(ecs).spawnAll(graph);

    expect(ecs.query(TrafficBrainComponent, RouteFollowerComponent, KinematicBodyComponent, ActiveComponent)).toHaveLength(
      TRAFFIC_COUNT,
    );
    expect(ecs.query(ParkedCarComponent, TrafficBrainComponent)).toHaveLength(PARKED_COUNT);
    expect(ecs.query(PoliceBrainComponent, RouteFollowerComponent, KinematicBodyComponent, ActiveComponent)).toHaveLength(
      POLICE_COUNT,
    );
    expect(ecs.query(RivalBrainComponent, KinematicBodyComponent, ActiveComponent)).toHaveLength(RIVAL_COUNT);
    expect(ecs.query(PedestrianBrainComponent, RenderableComponent)).toHaveLength(WALKER_COUNT);

    // Vehicles cast shadows, pedestrians don't.
    const casters = ecs.query(ShadowCasterComponent);
    expect(casters).toHaveLength(TRAFFIC_COUNT + POLICE_COUNT + RIVAL_COUNT + TAIL_COUNT);
  });

  test('crosswalk pedestrians stand on the curbs of signalised junctions', () => {
    const nodes = midtownRoadNodes();
    const ecs = new ECSWorld();
    const ids = makeFactory(ecs).spawnCrosswalkPedestrians({ nodes });
    expect(ids).toHaveLength(population.crossers.length);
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
    // Parked cars wait until there is a place for them near the player.
    for (const id of ecs.query(TrafficBrainComponent)) {
      expect(ecs.requireComponent(id, ActiveComponent).active).toBe(!ecs.hasComponent(id, ParkedCarComponent));
    }
  });

  test('buses get a long shadow from their dimensions, and honk low', () => {
    const ecs = new ECSWorld();
    makeFactory(ecs).spawnTraffic(graph);
    const bus = ecs
      .query(TrafficBrainComponent)
      .find((id) => ecs.requireComponent(id, TrafficBrainComponent).archetypeId === 'traffic_bus_green');
    expect(bus).toBeDefined();
    expect(ecs.requireComponent(bus!, ShadowCasterComponent).scaleZ).toBe(9.4);
    expect(ecs.requireComponent(bus!, TrafficBrainComponent).profile.honk.pitch).toBe(0.72);
  });

  test('an empty road graph spawns no route followers', () => {
    const ecs = new ECSWorld();
    makeFactory(ecs).spawnAll({ nodes: [] } as unknown as CityRoadGraph);
    expect(ecs.query(RouteFollowerComponent)).toHaveLength(0);
    expect(ecs.query(RivalBrainComponent)).toHaveLength(RIVAL_COUNT);
  });
});
