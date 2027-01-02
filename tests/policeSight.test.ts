import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PlayerVehicleComponent, PoliceBrainComponent, RouteFollowerComponent, SteeringComponent } from '@metro/sim/ecs/components';
import { PolicePursuitSystem } from '@metro/sim/ecs/police/policePursuitSystem';
import { CityResource } from '@metro/sim/ecs/resources';
import { vec3 } from '@metro/sim/engine/math';
import { type AgentPhysicsBody, RaycastVehicle, SpatialHashGrid, type StaticCollider } from '@metro/sim/engine/physics';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import type { CitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { policeTuningFor } from '@metro/sim/game/content/policeTuning';
import type { CityRoadEdge } from '@metro/sim/game/roadNetwork';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { findWaysTo } from '@metro/sim/game/waysIn';
import { Simulation } from '@metro/sim/sim/Simulation';
import { CHASING, ON_PATROL } from './policeJobs';

const DT = 1 / 60;
const TIERS = ['easy', 'normal', 'hard'] as const;

/** Streets 100 m apart round the player, who stands on the one in the middle. */
const SIZE = 9;
const nodes: CityRoadNode[] = [];
const edges: CityRoadEdge[] = [];
for (let r = 0; r < SIZE; r++) {
  for (let c = 0; c < SIZE; c++) {
    const id = r * SIZE + c;
    const neighbors = [c > 0 && id - 1, c < SIZE - 1 && id + 1, r > 0 && id - SIZE, r < SIZE - 1 && id + SIZE].filter((n) => n !== false);
    nodes.push({ id, x: (c - 4) * 100, z: (r - 4) * 100, neighbors });
    for (const b of neighbors) if (b > id) edges.push({ a: id, b, halfWidth: 8, laneOffsetM: 4, speedLimitMs: 14 } as CityRoadEdge);
  }
}

const wall = (minX: number, minZ: number, maxX: number, maxZ: number) => ({ kind: 'box', min: vec3.create(minX, 0, minZ), max: vec3.create(maxX, 12, maxZ) }) as StaticCollider;

function setup(tier: (typeof TIERS)[number], walls: StaticCollider[] = []) {
  const world = new ECSWorld();
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build(walls);
  world.setResource(CityResource, new CityResource({ spatialGrid, roadGraph: { nodes, edges } } as unknown as CitySim));
  const player = new RaycastVehicle(0, 0.7, 0, 0);
  player.applyArchetype(getVehicleArchetype('kestrel_gt'));
  world.addComponent(world.createEntity(), PlayerVehicleComponent, new PlayerVehicleComponent(player));
  const police = new PolicePursuitSystem();
  police.difficulty = tier;
  police.density = 1;
  world.addFixedSystem(police);
  const addCop = (x: number, z: number) => {
    const body: AgentPhysicsBody = { position: vec3.create(x, 0.7, z), velocity: vec3.create(), mass: 1400, radius: 1.7, stunTimer: 0, headingRad: 0 };
    const id = world.createEntity();
    const brain = Object.assign(new PoliceBrainComponent(), CHASING);
    brain.heatTimer = 10;
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(body))
      .addComponent(id, SteeringComponent, new SteeringComponent())
      .addComponent(id, ActiveComponent, new ActiveComponent(true))
      .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(40, 41))
      .addComponent(id, PoliceBrainComponent, brain);
    return { id, body, brain };
  };
  let now = 0;
  const run = (sec: number) => {
    for (let i = 0; i < sec / DT; i++) world.stepFixed(DT, (now += DT));
  };
  return { player, police, addCop, run };
}

describe('what the police know', () => {
  test('a chasing cop sees further the harder the game, in a clear line', () => {
    expect(TIERS.map((t) => policeTuningFor(t).sight.rangeM)).toEqual([150, 180, 220]);
    for (const tier of TIERS) {
      const { rangeM } = policeTuningFor(tier).sight;
      for (const [off, sees] of [[-5, true], [5, false]] as const) {
        const c = setup(tier);
        const cop = c.addCop(0, rangeM + off);
        c.run(0.5);
        expect(cop.brain.seesPlayer).toBe(sees);
        expect(c.police.searching).toBe(!sees);
      }
    }
  });

  test('nobody notices a player behind a wall, however near and fast', () => {
    const c = setup('hard', [wall(-40, 8, 40, 10)]);
    const cop = c.addCop(0, 16);
    c.player.velocity.x = 30;
    c.run(1);
    expect(cop.brain.seesPlayer).toBe(false);
    expect(c.police.searching).toBe(true);
    expect(c.police.state.hiddenSec).toBeGreaterThan(0.5);
  });

  test('one who sees the player tells every other cop on the chase', () => {
    const c = setup('normal', [wall(-300, 8, 300, 10)]);
    c.addCop(0, -40);
    const blind = [c.addCop(0, 60), c.addCop(90, 60), c.addCop(-250, 90)];
    c.run(1);
    c.player.position.x = 30;
    c.run(0.1);
    expect(c.police.searching).toBe(false);
    for (const { brain } of blind) {
      expect(brain.seesPlayer).toBe(false);
      expect(brain.chasing).toBe(true);
      expect(brain.searchLeg).toBe(0);
      expect(brain.lastKnownX).toBe(30);
    }
  });

  test('once they have lost the player, the two nearest come to that place from both sides', () => {
    const c = setup('normal', [wall(-300, 20, 300, 22), wall(-300, -22, 300, -20)]);
    // Half way between two junctions.
    c.player.position.x = 50;
    const near = c.addCop(0, 40);
    const second = c.addCop(-30, 40);
    const third = c.addCop(-80, 40);
    const offPlace = ({ brain }: typeof near) => Math.hypot(brain.lastKnownX - 50, brain.lastKnownZ);
    const { sidesSec } = policeTuningFor('normal').search;
    c.run(sidesSec - 0.3);
    // First all of them make for it.
    for (const cop of [near, second, third]) expect(offPlace(cop)).toBeLessThan(1);
    c.run(0.5);
    expect(c.police.searching).toBe(true);
    for (const cop of [near, third]) expect(offPlace(cop)).toBeLessThan(1);
    expect(second.brain.searchRound).toBe(true);
    expect([second.brain.lastKnownX, second.brain.lastKnownZ]).toEqual([100, 0]);
    // Once it is round there, it looks at the place itself.
    Object.assign(second.body.position, { x: 100, z: 0 });
    c.run(0.05);
    expect(second.brain.searchRound).toBe(false);
    expect(offPlace(second)).toBeLessThan(1);
  });
});

/** The gap between a building and the West 23rd Street ramp, where a car just fits. */
const GAP = { x: -1735.5, y: 0, z: 1702 };

function midtown() {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.leaveEvent();
  const all = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent, ActiveComponent).map((id) => ({ id, brain: sim.ecs.requireComponent(id, PoliceBrainComponent), kin: sim.ecs.requireComponent(id, KinematicBodyComponent) }));
  const cops = all.filter((c) => !c.brain.reserve).slice(0, 5);
  const put = ({ kin }: (typeof cops)[number], x: number, z: number) => {
    Object.assign(kin.body.position, { x, y: 0.65, z });
    kin.body.headingRad = Math.atan2(x - GAP.x, z - GAP.z);
    vec3.set(kin.body.velocity, 0, 0, 0);
  };
  const run = (sec: number, each?: (t: number) => void) => {
    for (let i = 0; i < sec / DT; i++) {
      sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
      sim.step(DT);
      each?.(i * DT);
    }
  };
  const off = ({ kin: { body } }: (typeof cops)[number], at = GAP) => Math.hypot(body.position.x - at.x, body.position.z - at.z);
  return { sim, cops, put, run, off };
}

describe('a narrow gap', () => {
  test('has the ways in that a car can drive, from both its ends', () => {
    const { sim } = midtown();
    const search = findWaysTo(sim.city, GAP, policeTuningFor('normal').gap);
    let step = search.next();
    while (!step.done) step = search.next();
    const ways = step.value;
    expect(ways.length).toBe(2);
    for (const way of ways) expect(way.at(-1)).toEqual({ x: GAP.x, z: GAP.z });
    expect(Math.hypot(ways[0][0].x - ways[1][0].x, ways[0][0].z - ways[1][0].z)).toBeGreaterThan(30);
  });

  test('one cop drives in to a player who stands there, the others wait outside', () => {
    const { sim, cops, put, run, off } = midtown();
    sim.settleAtPose(GAP.x, GAP.z, 0, undefined, false);
    const street = [[-1727, 1669], [-1700, 1676], [-1690, 1682], [-1720, 1652], [-1712, 1638]];
    cops.forEach((c, i) => {
      put(c, street[i][0], street[i][1]);
      Object.assign(c.brain, CHASING);
      c.brain.heatTimer = 30;
    });
    let onRamp = 0;
    let steps = 0;
    run(30, (t) => {
      if (t < 15) return;
      steps += cops.length;
      onRamp += cops.filter((c) => c.kin.body.position.y > 2.5).length;
    });
    expect(cops.filter((c) => c.brain.chasing && off(c) < 9).length).toBe(1);
    expect(onRamp / steps).toBeLessThan(0.1);
    const waiting = cops.filter((c) => c.brain.gapPart === 'wait');
    expect(waiting.length).toBeGreaterThan(1);
    for (const { kin } of waiting) expect(Math.hypot(kin.body.velocity.x, kin.body.velocity.z)).toBeLessThan(1);
    // Clear of the mouth they wait at, which is here: half a car and half a width, or nobody gets in past them.
    for (const { kin: { body: { position: at } } } of waiting) expect(Math.hypot(at.x + 1718, at.z - 1672)).toBeGreaterThan(4);
  }, 60_000);

  test('one who waits and is pushed into the mouth backs out of it again', () => {
    const { sim, cops, put, run, off } = midtown();
    sim.settleAtPose(GAP.x, GAP.z, 0, undefined, false);
    const [inside, waits] = cops;
    for (const c of cops.slice(2)) put(c, GAP.x + 900, GAP.z);
    put(inside, -1727, 1669);
    put(waits, -1700, 1676);
    for (const c of [inside, waits]) {
      Object.assign(c.brain, CHASING);
      c.brain.heatTimer = 30;
    }
    run(6);
    expect(waits.brain.gapPart).toBe('wait');
    const mouth = { x: -1717.5, y: 0, z: 1672 };
    Object.assign(waits.kin.body.position, { x: mouth.x + 0.5, z: mouth.z });
    vec3.set(waits.kin.body.velocity, 0, 0, 0);
    expect(off(waits, mouth)).toBeLessThan(1);
    run(8);
    expect(waits.brain.gapPart).toBe('wait');
    expect(off(waits, mouth)).toBeGreaterThan(6);
    expect(Math.hypot(waits.kin.body.velocity.x, waits.kin.body.velocity.z)).toBeLessThan(1);
  }, 60_000);

  test('cops left in there after a chase back out to the road, with the player far off', () => {
    const { sim, cops, put, run, off } = midtown();
    const far = sim.city.roadGraph.nodes.find((n) => (n.y ?? 0) < 0.1 && n.neighbors.length > 1 && Math.hypot(n.x - GAP.x, n.z - GAP.z) > 240 && Math.hypot(n.x - GAP.x, n.z - GAP.z) < 300)!;
    sim.settleAtPose(far.x, far.z, 0, undefined, false);
    run(1);
    const inside = [[-1735.5, 1696], [-1732, 1689], [-1730, 1682], [-1727, 1683], [-1724, 1677]];
    cops.forEach((c, i) => {
      put(c, inside[i][0], inside[i][1]);
      Object.assign(c.brain, ON_PATROL, { offRoute: true, standby: false, searchTimer: 0, heatTimer: 0 });
    });
    const out = new Set<number>();
    run(60, () => {
      for (const c of cops) if (off(c, { ...GAP, x: -1731, z: 1685 }) > 40) out.add(c.id);
    });
    expect(out.size).toBe(cops.length);
  }, 60_000);
});
