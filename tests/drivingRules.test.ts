import { describe, expect, test } from 'bun:test';
import { buildCatalog, ContentFormat, DRIVER_KINDS, type DriverKind, type DrivingRules, parseContent } from '@metro/content';
import { ECSWorld } from '@metro/shared';
import { TrafficAISystem } from '@metro/sim/ecs/aiSystems';
import { ActiveComponent, KinematicBodyComponent, PedestrianBrainComponent, PlayerVehicleComponent, PoliceBrainComponent, RouteFollowerComponent, SteeringComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { PoliceDriving } from '@metro/sim/ecs/police/policeDriving';
import { PolicePursuitSystem } from '@metro/sim/ecs/police/policePursuitSystem';
import { PoliceState } from '@metro/sim/ecs/police/policeState';
import { CityResource } from '@metro/sim/ecs/resources';
import { type RouteDriver, RouteKeeper } from '@metro/sim/ecs/routeKeeper';
import { vec3 } from '@metro/sim/engine/math';
import { type AgentPhysicsBody, RaycastVehicle, SpatialHashGrid, type StaticCollider } from '@metro/sim/engine/physics';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import type { CitySim } from '@metro/sim/game/citySim';
import { drivingRules } from '@metro/sim/game/content/drivingRules';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import { DRAWBRIDGE_CYCLE_SEC } from '@metro/sim/game/drawbridge';
import { wrongWayCost } from '@metro/sim/game/drivingRules';
import { type Approach, approachKey } from '@metro/sim/game/junctions';
import type { CityRoadEdge } from '@metro/sim/game/roadNetwork';
import { layShortcuts } from '@metro/sim/game/shortcuts';
import { signalLight, wearOutPatience } from '@metro/sim/game/trafficRules';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { ON_PATROL } from './policeJobs';

const DT = 1 / 60;
const STOP_M = 14;
const EAST = -Math.PI / 2;

interface Scene {
  light?: 'red' | 'green';
  /** The junction has no lights, and this road gives way. */
  sideRoad?: boolean;
  /** The drawbridge lies across the road, and is up. */
  bridge?: boolean;
  /** Somebody crosses the road here. */
  person?: { x: number; z: number };
  other?: { x: number; z: number; headingRad: number; speedMs: number };
  /** Meters from the junction, and beside the middle of the road: its lane is at 4.2. */
  m?: number;
  z?: number;
  /** Rules that would have the driver slow down here too. */
  without?: Partial<DrivingRules>;
}

/** How fast a driver who comes from the west to a crossing at (0, 0) means to go, with its usual rules or others. */
function speedOf(kind: DriverKind, scene: Scene, other: Partial<DrivingRules> = {}): number {
  const nodes: CityRoadNode[] = [
    { id: 0, x: 0, z: 0, neighbors: [1, 2, 3, 4], noSignal: scene.light === undefined },
    { id: 1, x: 300, z: 0, neighbors: [0] },
    { id: 2, x: -300, z: 0, neighbors: [0] },
    { id: 3, x: 0, z: -300, neighbors: [0] },
    { id: 4, x: 0, z: 300, neighbors: [0] },
  ] as CityRoadNode[];
  const edges = [1, 2, 3, 4].map((b) => ({ a: 0, b, halfWidth: 10, laneOffsetM: 4.2, speedLimitMs: 14 })) as CityRoadEdge[];
  const approach: Approach = { node: nodes[0], from: 2, dirX: 1, dirZ: 0, axis: 'ew', beyondM: 0, mouthM: 10, stopM: STOP_M, givesWay: scene.sideRoad ?? false };
  const world = new ECSWorld();
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build([]);
  const roadGraph = { nodes, edges, approaches: new Map([[approachKey(2, 0), approach]]) };
  const drawbridge = scene.bridge ? { x: -60, z: 0, halfSpan: 26, width: 20 } : undefined;
  world.setResource(CityResource, new CityResource({ spatialGrid, roadGraph, drawbridge } as unknown as CityResource['city']));
  const player = new RaycastVehicle(0, 0.7, 900, 0);
  player.applyArchetype(getVehicleArchetype('kestrel_gt'));
  world.addComponent(world.createEntity(), PlayerVehicleComponent, new PlayerVehicleComponent(player));

  const rules = { ...drivingRules(kind), ...other };
  const add = (x: number, z: number, headingRad: number, speedMs: number) => {
    const body: AgentPhysicsBody = { position: vec3.create(x, 0.7, z), velocity: vec3.create(-Math.sin(headingRad) * speedMs, 0, -Math.cos(headingRad) * speedMs), mass: 1400, radius: 1.7, stunTimer: 0, headingRad };
    const id = world.createEntity();
    const steer = new SteeringComponent();
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(body))
      .addComponent(id, SteeringComponent, steer)
      .addComponent(id, ActiveComponent, new ActiveComponent(true));
    return { id, steer };
  };
  const { id, steer } = add(-(scene.m ?? STOP_M + 3), scene.z ?? 4.2, EAST, 2);
  const route = new RouteFollowerComponent(2, 0);
  route.nextNodeId = 1;
  world.addComponent(id, RouteFollowerComponent, route);
  if (scene.other) {
    const o = add(scene.other.x, scene.other.z, scene.other.headingRad, scene.other.speedMs);
    world.addComponent(o.id, RouteFollowerComponent, new RouteFollowerComponent(4, 0)).addComponent(o.id, TrafficBrainComponent, new TrafficBrainComponent('buggy98', 14));
  }
  if (scene.person) {
    const at = vec3.create(scene.person.x, 0, scene.person.z);
    const walker = new PedestrianBrainComponent(at, at, 1);
    walker.walkT = 0.5;
    walker.crossing = { node: nodes[0] } as PedestrianBrainComponent['crossing'];
    world.addComponent(world.createEntity(), PedestrianBrainComponent, walker);
  }
  if (kind !== 'patrol' && kind !== 'off-duty') {
    if (kind !== 'traffic') throw new Error(`no scene for ${kind}`);
    world.addComponent(id, TrafficBrainComponent, new TrafficBrainComponent('buggy98', 14));
    const traffic = new TrafficAISystem();
    traffic.density = 1;
    traffic.rules = rules;
    world.addFixedSystem(traffic);
  } else {
    const brain = new PoliceBrainComponent();
    Object.assign(brain, ON_PATROL, { standbySec: 999 });
    if (kind === 'off-duty') Object.assign(brain, { searchTimer: 9, heatTimer: 0, lastKnownX: 290, lastKnownY: 0.7, lastKnownZ: 0 });
    world.addComponent(id, PoliceBrainComponent, brain);
    const police = new PolicePursuitSystem();
    police.density = 1;
    police.state.rules[kind] = rules;
    world.addFixedSystem(police);
  }
  const when = (light: string): number => Array.from({ length: 200 }, (_, t) => t).find((t) => signalLight(nodes[0], 2, t) === light && signalLight(nodes[0], 2, t + 2) === light)!;
  world.stepFixed(DT, scene.bridge ? DRAWBRIDGE_CYCLE_SEC * 0.7 : scene.light ? when(scene.light) : 0);
  return steer.targetSpeed;
}

/** One scene for each rule, in which it makes a driver slow down. */
const SCENES: Partial<Record<keyof DrivingRules, Scene>> = {
  stopsAtRed: { light: 'red' },
  stopsForDrawbridge: { bridge: true, m: 90 },
  brakesForPeople: { light: 'green', person: { x: -10, z: 4.2 } },
  givesWay: { sideRoad: true, other: { x: 4.2, z: 14, headingRad: 0, speedMs: 8 }, without: { keepsJunctionsClear: false } },
  keepsJunctionsClear: { light: 'green', other: { x: 2, z: 2, headingRad: 0, speedMs: 0 } },
  keepsLane: { light: 'green', m: 120, z: -4.2 },
};

describe('a rule in the file is what the driver does', () => {
  const rows = (Object.keys(SCENES) as (keyof typeof SCENES)[]).flatMap((rule) => (['traffic', 'patrol'] as const).map((kind) => [kind, rule] as const));
  test.each([...rows, ['off-duty', 'stopsAtRed'] as const, ['off-duty', 'stopsForDrawbridge'] as const])('%s: %s', (kind, rule) => {
    const scene = SCENES[rule]!;
    const minds = speedOf(kind, scene, { ...scene.without, [rule]: true });
    const not = speedOf(kind, scene, { ...scene.without, [rule]: false });
    expect(minds).toBeLessThan(not - 2);
    expect(speedOf(kind, scene, scene.without)).toBe(drivingRules(kind)[rule] ? minds : not);
  });

  test('who never drives against a one-way road takes any other way first', () => {
    expect(wrongWayCost({ oneWay: 'never' })).toBeGreaterThan(100);
    expect(wrongWayCost({ oneWay: 40 })).toBe(40);
  });
});

test('a driver whom nothing holds but a junction that stays full goes on after a while, and waits again at the next', () => {
  const driver = { gridlockSec: 0, gridlockClearTimer: 0 };
  let sec = 0;
  while (driver.gridlockClearTimer === 0 && sec < 60) {
    wearOutPatience(driver, true, DT);
    sec += DT;
  }
  expect(sec).toBeCloseTo(STREET_RULES.jam.afterSec, 1);
  expect(driver).toEqual({ gridlockSec: 0, gridlockClearTimer: STREET_RULES.jam.clearSec });
  driver.gridlockSec = 2;
  wearOutPatience(driver, false, DT);
  expect(driver.gridlockSec).toBe(0);
});

describe('the way by road', () => {
  const cityOf = (nodes: CityRoadNode[], walls: StaticCollider[]): CitySim => {
    const spatialGrid = new SpatialHashGrid(36);
    spatialGrid.build(walls);
    return { spatialGrid, roadGraph: { nodes }, isWaterAt: () => false, groundHeightAt: () => 0 } as unknown as CitySim;
  };
  const wall = (x: number, z: number, half: number): StaticCollider => ({ kind: 'box', min: { x: x - half, y: 0, z: z - half }, max: { x: x + half, y: 20, z: z + half } });
  const at = (x: number, z: number, headingRad: number): AgentPhysicsBody => ({ position: vec3.create(x, 0.65, z), velocity: vec3.create(), mass: 1400, radius: 1.7, stunTimer: 0, headingRad });

  /** From (0, 0) to (200, 0) straight on is one-way the other way; the way round is twice as long. */
  const oneWayTown = (): CitySim =>
    cityOf(
      [
        { id: 0, x: 0, z: 0, neighbors: [1, 2], trafficOut: [2], patrolOut: [2] },
        { id: 1, x: 200, z: 0, neighbors: [0, 3] },
        { id: 2, x: 0, z: 100, neighbors: [0, 3] },
        { id: 3, x: 200, z: 100, neighbors: [1, 2] },
      ] as CityRoadNode[],
      [wall(100, 0, 15)],
    );

  const chased = (city: CitySim, from: AgentPhysicsBody, toX: number, toZ: number, rules: DrivingRules): { nodes: (number | undefined)[]; goesTo: { x: number; z: number } } => {
    const brain = new PoliceBrainComponent();
    const goesTo = { ...new PoliceDriving(new PoliceState()).chaseWaypoint(city, brain, new KinematicBodyComponent(from), toX, 0.65, toZ, DT, rules) };
    return { nodes: brain.route.map((r) => r.node), goesTo };
  };

  test.each(['chase', 'hunt', 'off-duty'] as const)('%s: a cop minds one-way roads as much as its rules say', (kind) => {
    const nodes = (oneWay: DrivingRules['oneWay']) => chased(oneWayTown(), at(0, 5, 0), 200, 0, { ...drivingRules(kind), oneWay }).nodes;
    expect(nodes(1)).not.toContain(3);
    expect(nodes(40)).toContain(3);
    expect(nodes('never')).toContain(3);
  });

  test.each(['racer', 'rival'] as const)('%s: so does one who races', (kind) => {
    const nodes = (oneWay: DrivingRules['oneWay']) => {
      const d: RouteDriver = { route: [], routeIndex: 0, offWaySec: 0, wedgeX: 0, wedgeZ: 0, wedges: 0, backing: false };
      new RouteKeeper({ ...drivingRules(kind), oneWay }).plan(oneWayTown(), at(0, 5, 0), d, { x: 200, z: 0 });
      return d.route.map((r) => r.node);
    };
    expect(nodes(1)).not.toContain(3);
    expect(nodes(drivingRules(kind).oneWay)).toContain(3);
  });

  test('only a cop who may take a shortcut leaves out a corner by it, and only where that saves enough', () => {
    const nodes = [
      { id: 0, x: 0, z: 100, neighbors: [1] },
      { id: 1, x: 0, z: 0, neighbors: [0, 2] },
      { id: 2, x: 100, z: 0, neighbors: [1, 3] },
      { id: 3, x: 100, z: -100, neighbors: [2] },
    ] as CityRoadNode[];
    const edges = [[0, 1], [1, 2], [2, 3]].map(([a, b]) => ({ a, b, halfWidth: 8 })) as CityRoadEdge[];
    const city = cityOf(nodes, [wall(60, -30, 8)]);
    city.roadGraph = { nodes, edges };
    city.shortcuts = layShortcuts(city.roadGraph, [{ points: [{ x: 0, z: 60 }, { x: 60, z: 0 }] }]).filter((s) => s !== null);
    const middle = (shortcuts: DrivingRules['shortcuts']) => {
      const brain = new PoliceBrainComponent();
      new PoliceDriving(new PoliceState()).chaseWaypoint(city, brain, new KinematicBodyComponent(at(0, 95, 0)), 100, 0.65, -100, DT, { ...drivingRules('chase'), shortcuts });
      return brain.route.some((p) => p.x > 15 && p.x < 45 && p.z > 15 && p.z < 45);
    };
    expect(middle(20)).toBe(true);
    expect(middle(50)).toBe(false);
    expect(middle('never')).toBe(false);
  });
});

describe('the files', () => {
  const raw = (id: DriverKind, other: Record<string, unknown> = {}) => ({ ...drivingRules(id), ...other });

  test('every kind of driver has one', () => {
    for (const kind of DRIVER_KINDS) expect(drivingRules(kind).id).toBe(kind);
  });

  test('a wrong, missing, unknown or misspelled key is named, with its file', () => {
    const errors = (data: unknown): string => {
      const result = parseContent(data, 'driving/x.json', ContentFormat.DrivingRules);
      return result.ok ? '' : result.errors.join('\n');
    };
    expect(errors(raw('traffic'))).toBe('');
    expect(errors(raw('traffic', { stopsAtRed: 'yes' }))).toContain('driving/x.json: stopsAtRed: ');
    expect(errors(raw('traffic', { givesWay: undefined }))).toContain('driving/x.json: givesWay: ');
    expect(errors(raw('traffic', { stopsAtRedd: true }))).toContain('stopsAtRedd');
    expect(errors(raw('traffic', { oneWay: 0 }))).toContain('driving/x.json: oneWay: ');
    expect(errors(raw('traffic', { id: 'trafic' }))).toContain('driving/x.json: id: ');
  });

  test('a rule that could do nothing for a kind of driver is refused, and why', () => {
    const { errors } = buildCatalog([
      { source: 'driving/traffic.json', data: raw('traffic', { oneWay: 40 }) },
      { source: 'driving/off-duty.json', data: raw('off-duty', { givesWay: true }) },
    ]);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toStartWith('driving/traffic.json: oneWay: has to be "never" for "traffic": ');
    expect(errors[1]).toStartWith('driving/off-duty.json: givesWay: has to be false for "off-duty": ');
  });
});
