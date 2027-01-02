import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { AgentLocomotionSystem } from '@metro/sim/ecs/agentSystems';
import { ActiveComponent, KinematicBodyComponent, PlayerVehicleComponent, PoliceBrainComponent, RouteFollowerComponent, SteeringComponent } from '@metro/sim/ecs/components';
import { PolicePursuitSystem } from '@metro/sim/ecs/police/policePursuitSystem';
import { CityResource } from '@metro/sim/ecs/resources';
import { vec3 } from '@metro/sim/engine/math';
import { AgentPhysicsBody, RaycastVehicle, SpatialHashGrid } from '@metro/sim/engine/physics';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import { policeTuningFor } from '@metro/sim/game/content/policeTuning';
import { junctionsAhead, sideStreetSpots } from '@metro/sim/game/policeTactics';
import type { CityRoadEdge } from '@metro/sim/game/roadNetwork';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import type { CityWorld } from '../src/game/cityBuilder';
import { CHASING } from './policeJobs';

const DT = 1 / 60;

/** A square grid of streets, 100 m apart, with (0, 0) in the middle. */
const SIZE = 15;
const HALF = (SIZE - 1) / 2;
const nodes: CityRoadNode[] = [];
const edges: CityRoadEdge[] = [];
for (let r = 0; r < SIZE; r++) {
  for (let c = 0; c < SIZE; c++) {
    const id = r * SIZE + c;
    const neighbors = [c > 0 && id - 1, c < SIZE - 1 && id + 1, r > 0 && id - SIZE, r < SIZE - 1 && id + SIZE].filter((n) => n !== false);
    nodes.push({ id, x: (c - HALF) * 100, z: (r - HALF) * 100, neighbors });
    for (const b of neighbors) if (b > id) edges.push({ a: id, b, halfWidth: 7, path: false });
  }
}
const nodeAt = (x: number, z: number) => nodes.find((n) => n.x === x && n.z === z)!;

/** A player who drives up the street x = 0, toward -z, from z = 340, with one cop right behind them. */
function setup() {
  const world = new ECSWorld();
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build([]);
  const city = { spatialGrid, roadGraph: { nodes, edges } } as unknown as CityWorld;
  world.setResource(CityResource, new CityResource(city));
  const player = new RaycastVehicle(0, 0.7, 340, 0);
  player.applyArchetype(getVehicleArchetype('kestrel_gt'));
  world.addComponent(world.createEntity(), PlayerVehicleComponent, new PlayerVehicleComponent(player));
  const police = new PolicePursuitSystem();
  police.density = 1;
  world.addFixedSystem(police).addFixedSystem(new AgentLocomotionSystem());
  const addCop = (x: number, z: number, headingRad = 0) => {
    const body: AgentPhysicsBody = { position: vec3.create(x, 0.7, z), velocity: vec3.create(), mass: 1400, radius: 1.7, stunTimer: 0, headingRad };
    const id = world.createEntity();
    const brain = Object.assign(new PoliceBrainComponent(), CHASING, { heatTimer: 10 });
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(body, null))
      .addComponent(id, SteeringComponent, new SteeringComponent())
      .addComponent(id, ActiveComponent, new ActiveComponent(true))
      .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(0, 1))
      .addComponent(id, PoliceBrainComponent, brain);
    return { id, body, brain };
  };
  const reports: string[] = [];
  const report = police.control.report.bind(police.control);
  police.control.report = (...args) => {
    reports.push(args[1]);
    report(...args);
  };
  const drive = (sec: number, [vx, vz]: readonly [number, number], each?: () => void) => {
    vec3.set(player.velocity, vx, 0, vz);
    for (let i = 0; i < sec / DT; i++) {
      player.position.x += vx * DT;
      player.position.z += vz * DT;
      world.stepFixed(DT, i * DT);
      each?.();
    }
  };
  return { world, city, player, police, addCop, drive, reports };
}

/** Runs `fn` with so many interceptors at most, by heat; the tuning is shared, so it is put back. */
function withCars({ tuning: { intercept } }: PolicePursuitSystem, cars: number[], fn: () => void): void {
  const before = intercept.cars;
  intercept.cars = cars;
  try {
    fn();
  } finally {
    intercept.cars = before;
  }
}

/** One behind the player, two more so that it is a hot chase, and one on a street beside theirs, further on. */
function chase() {
  const s = setup();
  for (const z of [356, 366, 376]) s.addCop(0, z);
  const aside = s.addCop(100, 100, Math.PI / 2);
  return { ...s, aside };
}

describe('where a player can be cut off', () => {
  const road = { from: nodeAt(0, 400), to: nodeAt(0, 300) };

  test('the junctions down their street, the nearest first, and how far each is', () => {
    const ahead = junctionsAhead(nodes, road, 0, 340, 250);
    expect(ahead.map(({ node, alongM }) => [node.x, node.z, Math.round(alongM)])).toEqual([[0, 300, 40], [0, 200, 140], [0, 100, 240]]);
  });

  test('a car from a side street stands on one that crosses theirs and faces the junction', () => {
    const [, second] = junctionsAhead(nodes, road, 0, 340, 250);
    const spots = sideStreetSpots(nodes, second, 55);
    expect(spots.map(({ x, z }) => [x, z]).sort(([a], [b]) => a - b)).toEqual([[-55, 200], [55, 200]]);
    for (const { x, headingRad } of spots) expect(-Math.sin(headingRad) * Math.sign(-x)).toBeCloseTo(1);
    // One longer than the first piece of the street goes on along it.
    expect(sideStreetSpots(nodes, second, 130).map(({ x }) => Math.abs(x))).toEqual([130, 130]);
  });
});

describe('the interceptor', () => {
  test('one from a street aside is there before the player, stands still, and goes after them again once they are past', () => {
    const { aside, drive, player, reports } = chase();
    let there: { x: number; playerZ: number } | null = null;
    let role = '';
    drive(14, [0, -20], () => {
      if (aside.brain.cutNode >= 0) role = aside.brain.role;
      if (aside.brain.cutSec > 0) there ??= { x: aside.body.position.x, playerZ: player.position.z - aside.brain.cutZ };
    });
    expect(role).toBe('interceptor');
    expect(Math.abs(there!.x)).toBeLessThan(8);
    expect(there!.playerZ).toBeGreaterThan(10);
    expect(reports).toContain('cut-off');
    drive(12, [0, -20]);
    expect(aside.brain.cutNode).toBe(-1);
    expect(aside.brain.chasing).toBe(true);
  });

  test('whoever is right behind the player never leaves them for it', () => {
    const { drive, police, world } = chase();
    drive(10, [0, -20], () => {
      const nearest = police.state.chaseCandidates.reduce((a, b) => (b.dist < a.dist ? b : a));
      expect(world.requireComponent(nearest.id, PoliceBrainComponent).cutSec).toBe(0);
    });
  });

  test('it is called back when the player turns off, but not because they slow down', () => {
    const { aside, drive, police } = chase();
    for (let i = 0; i < 600 && aside.brain.cutNode < 0; i++) drive(DT, [0, -20]);
    const { cutNode } = aside.brain;
    expect(cutNode).toBeGreaterThanOrEqual(0);
    drive(police.tuning.intercept.graceSec + 0.5, [0, -5]);
    expect(aside.brain.cutNode).toBe(cutNode);
    drive(police.tuning.intercept.graceSec + police.tuning.intercept.everySec + 0.5, [-20, 0]);
    expect(aside.brain.cutNode).not.toBe(cutNode);
  });

  test('with 0 cars nobody is sent', () => {
    const { drive, police, reports } = chase();
    withCars(police, [0], () => drive(12, [0, -20]));
    expect(reports).not.toContain('cut-off');
  });

  test('nobody is sent while no cop sees the player', () => {
    const { aside, world, city, drive, police } = chase();
    withCars(police, [0], () => drive(1, [0, -20]));
    police.state.step.felt = false;
    police.control.intercepts.update(world, { dt: 1 }, () => 1);
    expect(aside.brain.cutNode).toBe(-1);
    expect(police.control.intercepts.sideStreet(world, city, () => true)).toBeNull();
    police.state.step.felt = true;
    police.control.intercepts.update(world, { dt: 1 }, () => 1);
    expect(aside.brain.cutNode).toBeGreaterThanOrEqual(0);
  });

  test('a car brought back to the chase comes from a side street that is free, or not at all', () => {
    const s = setup();
    for (const z of [356, 366, 376]) s.addCop(0, z);
    expect(s.police.control.intercepts.sideStreet(s.world, s.city, () => true)).toBeNull();
    s.drive(1, [0, -20]);
    const found = s.police.control.intercepts.sideStreet(s.world, s.city, () => true)!;
    expect(Math.abs(found.spot.x)).toBeCloseTo(s.police.tuning.intercept.sideM);
    expect(found.place.node.x).toBe(0);
    expect(found.place.node.z).toBeLessThan(s.player.position.z - s.police.tuning.intercept.aheadM[0]);
    expect(s.police.control.intercepts.sideStreet(s.world, s.city, () => false)).toBeNull();
  });

  test('how many there are is a number of the difficulty: one, one, two', () => {
    expect((['easy', 'normal', 'hard'] as const).map((tier) => Math.max(...policeTuningFor(tier).intercept.cars))).toEqual([1, 1, 2]);
  });
});
