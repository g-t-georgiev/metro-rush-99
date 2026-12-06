import type { Component } from '@metro/shared';
import { EntityKind } from '@metro/content';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PedestrianBrainComponent,
  SteeringComponent,
  TrafficBrainComponent,
} from '@metro/sim/ecs/components';
import { RenderableComponent, ShadowCasterComponent } from '../../ecs/presentationComponents';

/** Any component class, used only as a key here (never constructed by the registry). */
type ComponentClass = abstract new (...args: never[]) => Component;

/**
 * How the loader turns content of a kind into the running game:
 * - `bake`: folded into static world data (road graph, colliders, `PropGrid`, instanced meshes);
 * - `spawn`: becomes one ECS entity per instance, with the listed components;
 * - `reference`: data other content points at (markers, zones); no entity of its own.
 */
export type KindStage = 'bake' | 'spawn' | 'reference';

export interface KindSpec {
  stage: KindStage;
  /** Components a spawned entity of this kind carries (spawn kinds only). */
  components: readonly ComponentClass[];
  /** Systems that act on this kind, by name, for docs and the editor's inspector. */
  systems: readonly string[];
  /** The function that turns this kind's content into game data. */
  builtBy: string;
}

/**
 * The contract between content files and the engine: every `EntityKind` has
 * exactly one entry (the `satisfies` check fails the build if one is missing).
 */
export const KIND_REGISTRY = {
  [EntityKind.Road]: {
    stage: 'bake',
    components: [],
    systems: ['TrafficAISystem', 'RivalRaceSystem'],
    builtBy: 'cityBake.levelRoadNodes',
  },
  [EntityKind.Intersection]: {
    stage: 'bake',
    components: [],
    systems: ['TrafficAISystem (signals)', 'PedestrianAISystem (crosswalks)'],
    builtBy: 'cityBake.bakeLevel',
  },
  [EntityKind.Building]: {
    stage: 'bake',
    components: [],
    systems: ['AgentStaticCollisionSystem', 'VehiclePhysicsSystem'],
    builtBy: 'cityBake.bakeLevel',
  },
  [EntityKind.Landmark]: {
    stage: 'bake',
    components: [],
    systems: ['AgentStaticCollisionSystem', 'VehiclePhysicsSystem'],
    builtBy: 'cityBake.bakeLevel',
  },
  [EntityKind.Prop]: {
    stage: 'bake',
    components: [],
    systems: ['PropSimulationSystem', 'MissionSystem (rampage)'],
    builtBy: 'cityBake.bakeLevel',
  },
  [EntityKind.Ramp]: {
    stage: 'bake',
    components: [],
    systems: ['VehiclePhysicsSystem'],
    builtBy: 'cityBake.bakeLevel',
  },
  [EntityKind.Bridge]: {
    stage: 'bake',
    components: [],
    systems: ['VehiclePhysicsSystem'],
    builtBy: 'cityBake.bakeLevel',
  },
  [EntityKind.Drawbridge]: {
    stage: 'bake',
    components: [],
    systems: ['VehiclePhysicsSystem', 'TrafficAISystem (bridge gap)'],
    builtBy: 'cityBake.bakeLevel',
  },
  [EntityKind.River]: {
    stage: 'bake',
    components: [],
    systems: ['VehiclePhysicsSystem (quay walls, splashdown)'],
    builtBy: 'cityBake.bakeLevel',
  },
  [EntityKind.Ground]: {
    stage: 'bake',
    components: [],
    systems: ['VehiclePhysicsSystem (surface grip)', 'PedestrianAISystem'],
    builtBy: 'cityBake.bakeLevel',
  },
  [EntityKind.Transit]: {
    stage: 'bake',
    components: [],
    systems: ['AgentStaticCollisionSystem', 'VehiclePhysicsSystem'],
    builtBy: 'cityBake.bakeLevel',
  },
  [EntityKind.Vehicle]: {
    stage: 'spawn',
    components: [ActiveComponent, KinematicBodyComponent, SteeringComponent, TrafficBrainComponent, RenderableComponent, ShadowCasterComponent],
    systems: ['TrafficAISystem', 'PolicePursuitSystem', 'RivalRaceSystem', 'AgentLocomotionSystem', 'AgentTrafficCollisionSystem'],
    builtBy: 'population.resolvePopulation + prefabs.EntityFactory',
  },
  [EntityKind.Pedestrian]: {
    stage: 'spawn',
    components: [ActiveComponent, KinematicBodyComponent, SteeringComponent, PedestrianBrainComponent, RenderableComponent],
    systems: ['PedestrianAISystem', 'AgentLocomotionSystem'],
    builtBy: 'population.resolvePopulation + prefabs.EntityFactory',
  },
  [EntityKind.Marker]: {
    stage: 'reference',
    components: [],
    systems: ['MissionSystem'],
    builtBy: 'missions.missionsFromLevel',
  },
  [EntityKind.Zone]: {
    stage: 'reference',
    components: [],
    systems: ['PolicePursuitSystem', 'PedestrianAISystem'],
    builtBy: '(new in the level format)',
  },
} as const satisfies Record<EntityKind, KindSpec>;

export function kindSpec(kind: EntityKind): KindSpec {
  return KIND_REGISTRY[kind];
}
