import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { PolicePursuitSystem } from '@metro/sim/ecs/police/policePursuitSystem';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PlayerVehicleComponent,
  PoliceBrainComponent,
  RouteFollowerComponent,
  SteeringComponent,
  TrafficBrainComponent,
} from '@metro/sim/ecs/components';
import { AgentImpactEvent } from '@metro/sim/ecs/events';
import { CityResource } from '@metro/sim/ecs/resources';
import { vec3 } from '@metro/sim/engine/math';
import { AgentPhysicsBody, RaycastVehicle, SpatialHashGrid } from '@metro/sim/engine/physics';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { POLICE_TUNING, policeTuningFor } from '@metro/sim/game/content/policeTuning';
import { CityRoadEdge, roadEdgeKey } from '@metro/sim/game/roadNetwork';
import { speedLimitAt } from '@metro/sim/game/speedLimits';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { Simulation } from '@metro/sim/sim/Simulation';
import type { CityWorld } from '../src/game/cityBuilder';
import { CHASING, IN_BLOCK, ON_PATROL, WAITING } from './policeJobs';

const DT = 1 / 60;
const LIMIT_MS = 14;
const { notice: NOTICE, dispatch: DISPATCH } = POLICE_TUNING;

/** A square grid of 20 m wide streets, 200 m apart, the first junction at (-600, -600). */
const SIZE = 7;
const nodes: CityRoadNode[] = [];
const edges: CityRoadEdge[] = [];
for (let r = 0; r < SIZE; r++) {
  for (let c = 0; c < SIZE; c++) {
    const id = r * SIZE + c;
    const neighbors = [c > 0 && id - 1, c < SIZE - 1 && id + 1, r > 0 && id - SIZE, r < SIZE - 1 && id + SIZE].filter((n) => n !== false);
    nodes.push({ id, x: (c - 3) * 200, z: (r - 3) * 200, neighbors });
    for (const b of neighbors) if (b > id) edges.push({ a: id, b, halfWidth: 10, laneOffsetM: 4.4, speedLimitMs: LIMIT_MS } as CityRoadEdge);
  }
}

function setup() {
  const world = new ECSWorld();
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build([]);
  world.setResource(CityResource, new CityResource({ spatialGrid, roadGraph: { nodes, edges } } as unknown as CityWorld));
  const player = new RaycastVehicle(0, 0.7, 0, 0);
  player.applyArchetype(getVehicleArchetype('kestrel_gt'));
  world.addComponent(world.createEntity(), PlayerVehicleComponent, new PlayerVehicleComponent(player));
  const police = new PolicePursuitSystem();
  police.density = 1;
  world.addFixedSystem(police);
  const addCop = (x: number, z: number, chasing = false) => {
    const body: AgentPhysicsBody = { position: vec3.create(x, 0.7, z), velocity: vec3.create(), mass: 1400, radius: 1.7, stunTimer: 0, headingRad: 0 };
    const id = world.createEntity();
    const brain = new PoliceBrainComponent();
    Object.assign(brain, chasing ? CHASING : ON_PATROL);
    brain.heatTimer = chasing ? 10 : 0;
    const steer = new SteeringComponent();
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(body))
      .addComponent(id, SteeringComponent, steer)
      .addComponent(id, ActiveComponent, new ActiveComponent(true))
      .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(24, 17))
      .addComponent(id, PoliceBrainComponent, brain);
    return { id, body, brain, steer };
  };
  let now = 0;
  const run = (sec: number, each?: () => void) => {
    for (let i = 0; i < sec / DT; i++) {
      world.stepFixed(DT, (now += DT));
      each?.();
    }
  };
  const hit = (id: number, speed: number) => {
    world.events.send(AgentImpactEvent, new AgentImpactEvent(id, speed));
    world.events.swap();
  };
  return { world, player, police, addCop, run, hit };
}

describe('what a cop minds', () => {
  test('the speed limit is the road\'s own, and off the road there is none', () => {
    expect(speedLimitAt({ nodes, edges }, 0, 0, 50)).toBe(LIMIT_MS);
    expect(speedLimitAt({ nodes, edges }, 100, 0, 100)).toBeNull();
    // Under a raised road.
    expect(speedLimitAt({ nodes, edges }, 0, 6, 50)).toBeNull();
  });

  test('going far over it in sight of one, not a little', () => {
    for (const [over, minds] of [[-2, false], [2, true]] as const) {
      const { player, addCop, run } = setup();
      const { brain } = addCop(5, 30);
      vec3.set(player.velocity, 0, 0, -(LIMIT_MS + NOTICE.overLimitMs + over));
      run(0.5);
      expect(brain.chasing).toBe(minds);
    }
  });

  test('driving into somebody\'s car in sight of one, but not being driven into', () => {
    for (const [speedMs, minds] of [[10, true], [0, false]] as const) {
      const { player, addCop, run, hit } = setup();
      const { brain } = addCop(5, 30);
      vec3.set(player.velocity, 0, 0, -speedMs);
      run(0.5);
      expect(brain.chasing).toBe(false);
      hit(9999, NOTICE.carBumpMs + 1);
      run(DT);
      expect(brain.chasing).toBe(minds);
    }
  });

  test('being hit, wherever it is: on its round, at a red light, parked, far from anyone who saw it', () => {
    for (const how of ['driving', 'waiting', 'parked'] as const) {
      const { player, addCop, run, hit } = setup();
      const { id, brain, steer } = addCop(3, 100);
      vec3.set(player.velocity, 0, 0, -8);
      run(0.2);
      if (how === 'parked') Object.assign(brain, { ...WAITING, standby: true, standbyX: 3, standbyZ: 100, standbySec: 60 });
      if (how !== 'driving') steer.stop();
      expect(brain.chasing).toBe(false);
      hit(id, 0.5);
      run(DT);
      expect(brain.chasing).toBe(true);
      expect(brain.standby).toBe(false);
    }
  });

  test('a chase that comes past: it always joins in, parked or not, however slow the player', () => {
    for (const parked of [false, true]) {
      const { player, addCop, run } = setup();
      addCop(0, 20, true);
      const { brain } = addCop(8, -30);
      if (parked) Object.assign(brain, { ...WAITING, standby: true, standbyX: 8, standbyZ: -30, standbySec: 60 });
      vec3.set(player.velocity, 0, 0, -5);
      run(0.5);
      expect(brain.chasing).toBe(true);
    }
  });
});

describe('calling cars to a chase', () => {
  test('the nearest free one, wherever it is on the list, and one call at a time', () => {
    const { player, police, addCop, run } = setup();
    addCop(0, 20, true);
    const far = addCop(0, 290);
    const near = addCop(150, 0);
    const next = addCop(-155, 0);
    vec3.set(player.velocity, 0, 0, -(POLICE_TUNING.heat.fastMs + 1));
    run(DT);
    expect(police.heatLevel).toBe(2);
    expect([near, next, far].map((c) => c.brain.chasing)).toEqual([true, false, false]);
    run(DISPATCH.againSec + 0.1);
    expect([near, next, far].map((c) => c.brain.chasing)).toEqual([true, true, false]);
    // That is all heat 2 takes, for now.
    expect(police.wantedCars).toBe(DISPATCH.cars[1]);
  });

  test('from further off the longer the chase', () => {
    const { player, police, addCop, run } = setup();
    addCop(0, 20, true);
    const { brain } = addCop(DISPATCH.startM + 60, 0);
    vec3.set(player.velocity, 0, 0, -(POLICE_TUNING.heat.fastMs + 1));
    run(1);
    expect(brain.chasing).toBe(false);
    expect(police.shortOfCars).toBe(false);
    run(60 / DISPATCH.growMs + 1);
    expect(brain.chasing).toBe(true);
  });

  test('more of them when nobody gets near', () => {
    const { player, police, addCop, run } = setup();
    const { body } = addCop(0, 100, true);
    vec3.set(player.velocity, 0, 0, -(POLICE_TUNING.heat.fastMs + 1));
    run(DISPATCH.aloneSec + 1, () => vec3.set(body.position, 0, 0.7, 100));
    expect(police.wantedCars).toBe(DISPATCH.cars[1] + 1);
  });

  test('nobody while they are still looking for the player', () => {
    const { player, police, addCop, run } = setup();
    addCop(0, POLICE_TUNING.sight.rangeM + 40, true);
    const { brain } = addCop(DISPATCH.startM - 20, 0);
    vec3.set(player.velocity, 0, 0, -(POLICE_TUNING.heat.fastMs + 1));
    run(2);
    expect(police.searching).toBe(true);
    expect(brain.chasing).toBe(false);
  });

  test('a harder level sends more, sooner', () => {
    const [easy, hard] = [policeTuningFor('easy').dispatch, policeTuningFor('hard').dispatch];
    for (const i of [0, 1, 2]) expect(hard.cars[i]).toBeGreaterThan(easy.cars[i]);
    expect(hard.againSec).toBeLessThan(easy.againSec);
  });
});

const CITIES = ['midtown', 'chicago'];
const simOf = (city: string) => new Simulation({ level: getLevel(city), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
const copsOf = (sim: Simulation) =>
  sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent).map((id) => ({
    id,
    brain: sim.ecs.requireComponent(id, PoliceBrainComponent),
    body: sim.ecs.requireComponent(id, KinematicBodyComponent).body,
    route: sim.ecs.requireComponent(id, RouteFollowerComponent),
  }));
const isParked = ({ brain, body }: ReturnType<typeof copsOf>[number]) =>
  brain.standby && Math.hypot(body.position.x - brain.standbyX, body.position.z - brain.standbyZ) < 3 && Math.hypot(body.velocity.x, body.velocity.z) < 0.3;
const HOLD = { throttle: 0, brake: 1, steer: 0, handbrake: true };

describe('cops who wait at the kerb', () => {
  for (const city of CITIES) {
    test(`${city}: some do, clear of the lane, while others drive, and traffic goes by`, () => {
      // How many streets near the player have room at the kerb varies, so look from three places.
      let waited = 0;
      for (const place of [null, { x: 0, z: 0 }, city === 'chicago' ? { x: 900, z: 200 } : { x: -600, z: 200 }]) {
        const sim = simOf(city);
        if (place) sim.settleAtPose(place.x, place.z, 0, undefined, false);
        const cops = copsOf(sim);
        const seen = new Set<number>();
        let most = 0;
        let stuckSec = 0;
        for (let i = 0; i < 75 * 60; i++) {
          sim.setPlayerInput(HOLD);
          sim.step(DT);
          if (i % 30) continue;
          const parked = cops.filter(isParked);
          most = Math.max(most, parked.length);
          for (const { id, brain, body, route } of parked) {
            seen.add(id);
            const { nodes: at, edges: roads } = sim.city.roadGraph;
            const [a, b] = [at[route.currentNodeId], at[route.targetNodeId]];
            const road = roads!.find((e) => roadEdgeKey(e.a, e.b) === roadEdgeKey(a.id, b.id))!;
            const len = Math.hypot(b.x - a.x, b.z - a.z);
            const rightM = ((body.position.z - a.z) * (b.x - a.x) - (body.position.x - a.x) * (b.z - a.z)) / len;
            expect(rightM - road.laneOffsetM!).toBeGreaterThan(2.6);
            expect(rightM + 0.9).toBeLessThan(road.halfWidth);
            expect(brain.chasing).toBe(false);
            // Nobody queues behind it.
            for (const t of sim.ecs.query(TrafficBrainComponent, KinematicBodyComponent)) {
              const o = sim.ecs.requireComponent(t, KinematicBodyComponent).body;
              const back = (body.position.x - o.position.x) * -Math.sin(body.headingRad) + (body.position.z - o.position.z) * -Math.cos(body.headingRad);
              const near = Math.hypot(o.position.x - body.position.x, o.position.z - body.position.z) < 11 && back > 0 && Math.cos(o.headingRad - body.headingRad) > 0.7;
              if (near && Math.hypot(o.velocity.x, o.velocity.z) < 0.5) stuckSec += 0.5;
            }
          }
        }
        waited += seen.size;
        expect(seen.size).toBeGreaterThan(1);
        expect(most).toBeLessThanOrEqual(Math.round(POLICE_TUNING.standby.share * cops.length));
        expect(stuckSec).toBeLessThan(3);
      }
      expect(waited).toBeGreaterThan(7);
    }, 60_000);
  }
});

describe('rewinding with the police about', () => {
  /** Steps back `sec` seconds of play and drives on from there. */
  const rewind = (sim: Simulation, sec: number) => {
    expect(sim.beginRewind()).toBe(true);
    for (let i = 0; i < (sec / 2.5) * 60; i++) sim.stepRewind(DT, 2.5);
    sim.resumeRewind();
  };

  test('in the middle of a chase nobody gets stuck, and the chase goes on', () => {
    const sim = simOf('midtown');
    const cops = copsOf(sim);
    const from = { ...sim.vehicle.position };
    const near = [...cops].sort((a, b) => Math.hypot(a.body.position.x - from.x, a.body.position.z - from.z) - Math.hypot(b.body.position.x - from.x, b.body.position.z - from.z)).slice(0, 3);
    const drive = (sec: number) => {
      for (let i = 0; i < sec * 60; i++) {
        sim.setPlayerInput(HOLD);
        sim.step(DT);
      }
    };
    drive(1);
    for (const { brain } of near) Object.assign(brain, { ...CHASING, heatTimer: 60 });
    drive(3);
    const heat = sim.police.heatLevel;
    drive(6);
    sim.police.state.heatLevel = heat + 1;
    expect(sim.police.anyChasing).toBe(true);
    rewind(sim, 6);
    drive(DT);
    // The heat goes back with the cars.
    expect(sim.police.heatLevel).toBe(heat);
    const was = near.map(({ body }) => ({ ...body.position }));
    drive(12);
    for (const [i, { brain, body }] of near.entries()) {
      const moved = Math.hypot(body.position.x - was[i].x, body.position.z - was[i].z);
      const there = Math.hypot(body.position.x - sim.vehicle.position.x, body.position.z - sim.vehicle.position.z) < 30;
      expect(moved > 10 || there || !brain.chasing).toBe(true);
    }
  }, 60_000);

  test('a parked cop still waits, one put back on the road pulls over again', () => {
    const sim = simOf('midtown');
    const cops = copsOf(sim);
    const step = () => {
      sim.setPlayerInput({ ...HOLD, brake: 0 });
      sim.step(DT);
    };
    // One on its way to the kerb, with the player on the same street: only what is near them is put back.
    let cop = cops.find((c) => c.brain.standby);
    for (let i = 0; i < 90 * 60 && !cop; i++) {
      step();
      cop = cops.find((c) => c.brain.standby);
    }
    const { brain, body, route } = cop!;
    const spot = { x: brain.standbyX, z: brain.standbyZ };
    const { nodes: at, edges } = sim.city.roadGraph;
    const [a, b] = [at[route.currentNodeId], at[route.targetNodeId]];
    // On the sidewalk to the left: a car put down on the road may be run into, which begins a chase.
    const { halfWidth } = edges!.find((e) => (e.a === a.id && e.b === b.id) || (e.a === b.id && e.b === a.id))!;
    const aside = (halfWidth + 2) / Math.hypot(b.x - a.x, b.z - a.z);
    sim.vehicle.reset((a.x + b.x) / 2 + (b.z - a.z) * aside, 1, (a.z + b.z) / 2 - (b.x - a.x) * aside, body.headingRad);
    for (let i = 0; i < 30 * 60 && !isParked(cop!); i++) step();
    expect(isParked(cop!)).toBe(true);
    for (let i = 0; i < 60; i++) step();
    rewind(sim, 4);
    expect(isParked(cop!)).toBe(false);
    for (let i = 0; i < 12 * 60; i++) step();
    expect(cop!.brain.standby).toBe(true);
    expect({ x: cop!.brain.standbyX, z: cop!.brain.standbyZ }).toEqual(spot);
    expect(isParked(cop!)).toBe(true);
  }, 60_000);

  test('no roadblock is left behind when its cars are put back where they came from', () => {
    const sim = simOf('midtown');
    const [a, b, chaser] = copsOf(sim);
    sim.setPlayerInput(HOLD);
    sim.step(DT);
    Object.assign(chaser.brain, { ...CHASING, heatTimer: 60 });
    const slots = [a, b].map(({ body }) => ({ x: body.position.x, z: body.position.z }));
    const site = { x: slots[0].x, z: slots[0].z, dirX: 1, dirZ: 0 } as never;
    const setUp = () => {
      for (const { brain } of [a, b]) Object.assign(brain, IN_BLOCK);
      sim.police.roadblock = { site, cops: [a.id, b.id], slots, age: 0 };
    };
    setUp();
    sim.police.afterRewind(sim.ecs);
    expect(sim.police.roadblock).not.toBeNull();
    a.body.position.x += 30;
    sim.police.afterRewind(sim.ecs);
    expect(sim.police.roadblock).toBeNull();
    expect([a.brain.roadblock, b.brain.roadblock]).toEqual([false, false]);
    expect(chaser.brain.chasing).toBe(true);
  });
});
