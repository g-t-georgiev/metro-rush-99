import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PoliceBrainComponent,
  RivalBrainComponent,
  TrafficBrainComponent,
} from '@metro/sim/ecs/components';
import { vec3 } from '@metro/sim/engine/math';
import { collectMinimapMarkers, computeGearAndRpm, GearboxView } from '../src/game/telemetry';
import { CHASING } from './policeJobs';

const TOP = 60; // m/s -> 216 km/h

function box(speedMs: number, over: Partial<GearboxView> = {}): GearboxView {
  return { forwardSpeedMs: speedMs, transmissionMode: 'auto', manualGear: 1, config: { topSpeedMs: TOP }, ...over };
}

describe('computeGearAndRpm', () => {
  test('automatic: neutral at rest, reverse when backing up', () => {
    expect(computeGearAndRpm(box(0), 0)).toEqual({ gear: 'N', rpmNorm: 0.14 });
    expect(computeGearAndRpm(box(-5), 0).gear).toBe('R');
  });

  test('automatic: gears climb with speed and the needle stays in range', () => {
    let last = 0;
    for (let kmh = 5; kmh <= 216; kmh += 5) {
      const r = computeGearAndRpm(box(kmh / 3.6), 0);
      const g = Number(r.gear);
      expect(g).toBeGreaterThanOrEqual(last);
      expect(r.rpmNorm).toBeGreaterThanOrEqual(0.2);
      expect(r.rpmNorm).toBeLessThanOrEqual(0.98);
      last = g;
    }
    expect(last).toBe(5);
  });

  test('manual: shows M-gears, and throttle revs only in neutral', () => {
    expect(computeGearAndRpm(box(20, { transmissionMode: 'manual', manualGear: 3 }), 0).gear).toBe('M3');
    const idle = computeGearAndRpm(box(0, { transmissionMode: 'manual', manualGear: 0 }), 0);
    const revved = computeGearAndRpm(box(0, { transmissionMode: 'manual', manualGear: 0 }), 1);
    expect(idle.gear).toBe('N');
    expect(revved.rpmNorm).toBeGreaterThan(idle.rpmNorm);
  });
});

describe('collectMinimapMarkers', () => {
  function agent(world: ECSWorld, x: number, active: boolean, brain: object, ctor: never): void {
    const id = world.createEntity();
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent({
        position: vec3.create(x, 0, 0),
        velocity: vec3.create(),
        mass: 1000,
        radius: 1,
        stunTimer: 0,
        headingRad: 0,
      }))
      .addComponent(id, ActiveComponent, new ActiveComponent(active))
      .addComponent(id, ctor, brain as never);
  }

  test('labels each active agent by its brain and always includes the train', () => {
    const world = new ECSWorld();
    const cop = new PoliceBrainComponent();
    Object.assign(cop, CHASING);
    agent(world, 1, true, new TrafficBrainComponent('buggy98', 10), TrafficBrainComponent as never);
    agent(world, 2, true, cop, PoliceBrainComponent as never);
    agent(world, 3, true, new RivalBrainComponent('Viper Blue', 40), RivalBrainComponent as never);
    agent(world, 4, false, new TrafficBrainComponent('buggy98', 10), TrafficBrainComponent as never);

    const { aiMarkers, remotePeers } = collectMinimapMarkers(world, { x: 9, z: 9 });
    expect(remotePeers).toEqual([]);
    expect(aiMarkers).toEqual([
      { x: 9, z: 9, kind: 'train' },
      { x: 1, z: 0, kind: 'traffic' },
      { x: 2, z: 0, kind: 'police', chasing: true },
      { x: 3, z: 0, kind: 'rival' },
    ]);
  });
});
