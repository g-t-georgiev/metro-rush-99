import { describe, expect, test } from 'bun:test';
import { DIFFICULTY_TIERS } from '@metro/content';
import { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PlayerVehicleComponent, SlipstreamComponent } from '@metro/sim/ecs/components';
import { SlipstreamSystem } from '@metro/sim/ecs/slipstreamSystem';
import { vec3 } from '@metro/sim/engine/math';
import { RaycastVehicle, SpatialHashGrid } from '@metro/sim/engine/physics';
import { PropGrid } from '@metro/sim/engine/propGrid';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { SLIPSTREAM } from '@metro/sim/game/content/slipstream';
import { pocketBehind, type SlipCar, stepTow } from '@metro/sim/game/slipstream';
import { vehicleConfigFromSpec } from '@metro/sim/engine/physics';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { Simulation } from '@metro/sim/sim/Simulation';
import { BOOST_LOOK } from '../src/game/content/boostLook';
import { SlipstreamWind } from '../src/game/slipstreamWind';

const DT = 1 / 60;
const { pocket } = SLIPSTREAM;
const GRID = new SpatialHashGrid(20);
const PROPS = new PropGrid([]);

/** Facing -z. */
const car = (over: Partial<SlipCar> = {}): SlipCar => ({ x: 0, y: 0.6, z: 0, vx: 0, vz: -35, headingRad: 0, halfLength: 2.2, halfWidth: 0.95, ...over });
const behind = (gapM: number, over: Partial<SlipCar> = {}) => pocketBehind(car({ z: gapM + 4.4, ...over }), car(), pocket);

function world(driver: SlipstreamComponent['driver'], gapM: number) {
  const ecs = new ECSWorld();
  const spec = getVehicleArchetype('kestrel_gt');
  const place = (z: number) => {
    const v = new RaycastVehicle(0, 0.7, z, 0, vehicleConfigFromSpec(spec));
    v.velocity.z = -30;
    return v;
  };
  const lead = place(4000);
  const me = place(4000 + gapM + spec.halfLength * 2);
  const add = (v: RaycastVehicle, player: boolean) => {
    const id = ecs.createEntity();
    if (player) ecs.addComponent(id, PlayerVehicleComponent, new PlayerVehicleComponent(v));
    else {
      const body = { position: v.position, velocity: v.velocity, mass: 1400, radius: 2, halfLength: spec.halfLength, halfWidth: spec.halfWidth, stunTimer: 0, headingRad: 0 };
      const kin = new KinematicBodyComponent(body, null);
      kin.vehicle = v;
      ecs.addComponent(id, KinematicBodyComponent, kin).addComponent(id, ActiveComponent, new ActiveComponent(true));
    }
    return id;
  };
  add(lead, driver !== 'player');
  const id = add(me, driver === 'player');
  const slip = new SlipstreamComponent(driver);
  ecs.addComponent(id, SlipstreamComponent, slip);
  const system = new SlipstreamSystem();
  const drive = (sec: number) => {
    for (let i = 0; i < sec * 60; i++) {
      system.update(ecs, { dt: DT, alpha: 1, elapsedTime: i * DT });
      for (const v of [lead, me]) v.step({ throttle: 1, brake: 0, steer: 0, handbrake: false }, GRID, PROPS, 1e6, DT);
    }
  };
  return { ecs, system, slip, lead, me, drive, gap: () => me.position.z - lead.position.z - spec.halfLength * 2 };
}

describe('where the pull is', () => {
  test('all of it close behind a fast car, less further back, none past its reach', () => {
    expect(behind(pocket.fullM - 1)).toBe(1);
    const mid = behind((pocket.fullM + pocket.reachM) / 2);
    expect(mid).toBeGreaterThan(0.3);
    expect(mid).toBeLessThan(0.7);
    expect(behind(pocket.reachM + 1)).toBe(0);
  });

  test('none beside it, in front of it, behind a slow car, going the other way or on the road below', () => {
    expect(behind(6, { x: 3.2 })).toBe(0);
    expect(behind(-12)).toBe(0);
    expect(behind(6, { headingRad: Math.PI })).toBe(0);
    expect(behind(6, { y: 6 })).toBe(0);
    expect(pocketBehind(car({ z: 10 }), car({ vz: -10 }), pocket)).toBe(0);
  });

  test('it builds up, and lasts a moment after pulling out', () => {
    let tow = 0;
    for (let i = 0; i < SLIPSTREAM.fillSec * 60 + 1; i++) tow = stepTow(tow, 1, DT, SLIPSTREAM);
    expect(tow).toBe(1);
    for (let i = 0; i < SLIPSTREAM.fadeSec * 30; i++) tow = stepTow(tow, 0, DT, SLIPSTREAM);
    expect(tow).toBeCloseTo(0.5, 1);
  });
});

describe('what it does', () => {
  test('of two equal cars flat out the one behind catches up, clearly', () => {
    const { drive, gap, lead, me } = world('player', 16);
    drive(4);
    expect(gap()).toBeLessThan(4);
    expect(me.forwardSpeedMs - lead.forwardSpeedMs).toBeGreaterThan(4);
  });

  test('the player, racers and cops get it by the same rule, each its share of the difficulty', () => {
    for (const tier of DIFFICULTY_TIERS) {
      for (const driver of ['player', 'racers', 'police'] as const) {
        const { drive, me, system, slip } = world(driver, 8);
        system.difficulty = tier;
        drive(SLIPSTREAM.fillSec + 0.1);
        expect(slip.tow).toBe(1);
        expect(me.pull.topSpeed).toBeCloseTo(1 + SLIPSTREAM.topSpeed * SLIPSTREAM.tiers[tier][driver], 5);
        expect(me.pull.engine).toBeCloseTo(1 + SLIPSTREAM.engine * SLIPSTREAM.tiers[tier][driver], 5);
      }
    }
  });

  test('other players leave one too', () => {
    const { ecs, system, slip } = world('player', 200);
    const { vehicle } = ecs.requireComponent(ecs.query(PlayerVehicleComponent)[0], PlayerVehicleComponent);
    system.others = [car({ x: vehicle.position.x, y: vehicle.position.y, z: vehicle.position.z - 12 })];
    system.update(ecs, { dt: DT, alpha: 1, elapsedTime: 0 });
    expect(slip.tow).toBeGreaterThan(0);
  });

  test('every racer in the city has it; a run the server drives again has none for the player', () => {
    const sim = new Simulation({ level: getLevel('midtown')!, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const drivers = sim.ecs.query(SlipstreamComponent).map((id) => sim.ecs.requireComponent(id, SlipstreamComponent).driver);
    expect(new Set(drivers)).toEqual(new Set(['player', 'racers', 'police']));
    const { x, y, z } = sim.vehicle.position;
    vec3.set(sim.vehicle.velocity, 0, 0, -30);
    sim.vehicle.reset(x, y, z, 0);
    const lead = car({ x, y, z: z - 10 });
    const step = () => {
      vec3.set(sim.vehicle.velocity, 0, 0, -30);
      lead.z = sim.vehicle.position.z - 10;
      sim.slipstream.others = [lead];
      sim.step(DT);
      return sim.vehicle.pull.engine;
    };
    expect(step()).toBeGreaterThan(1);
    sim.agentCollisions = false;
    expect(step()).toBe(1);
  });
});

describe('how it looks', () => {
  test('air streams past a car in tow, and is gone once it has none', () => {
    const { ecs, slip, me } = world('player', 8);
    const wind = new SlipstreamWind(BOOST_LOOK.slipstream.streaks, () => 0.5);
    const steps = (sec: number) => {
      for (let i = 0; i < sec * 60; i++) wind.step(ecs, DT, me.position);
    };
    steps(0.5);
    expect(wind.count).toBe(0);
    slip.tow = 1;
    steps(1);
    expect(wind.count).toBeGreaterThan(10);
    expect(wind.count).toBeLessThanOrEqual(BOOST_LOOK.slipstream.streaks.most);
    expect(wind.data.subarray(0, wind.count * 8).every(Number.isFinite)).toBe(true);
    slip.tow = 0;
    steps(BOOST_LOOK.slipstream.streaks.lifeSec + 0.1);
    expect(wind.count).toBe(0);
  });
});
