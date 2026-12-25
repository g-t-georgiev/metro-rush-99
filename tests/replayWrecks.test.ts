import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { RaceReplayPlayer, RaceReplayRecorder } from '@metro/sim/sim/raceReplay';
import { Simulation } from '@metro/sim/sim/Simulation';
import { RemoteVehicleComponent } from '../src/ecs/presentationComponents';
import { spawnRemoteCar } from '../src/ecs/systems';
import { showDamage } from '../src/ecs/wreckLook';
import type { GPUMesh } from '../src/engine/renderer';
import { replayWreckSmoke } from '../src/game/policeSmoke';

const DT = 1 / 60;

describe('a wrecked police car in a replay', () => {
  test('is a wreck from the moment it was one until it was whole again, wound either way', () => {
    const rec = new RaceReplayRecorder();
    rec.startSession('midtown', 'm', 10, []);
    for (let t = 0; t <= 5; t += 0.05) rec.captureKeyFrame(10 + t, []);
    rec.recordEvent(12, 'wrecked', 3, 0, 0, 0);
    rec.recordEvent(14, 'repaired', 3, 0, 0, 0);
    const replay = new RaceReplayPlayer(rec.buildRecording());
    for (const [at, wrecked] of [[1, false], [3, true], [4.5, false], [2.5, true], [0, false]] as const) {
      replay.seek(at);
      expect(replay.isWrecked(3)).toBe(wrecked);
      expect(replay.isWrecked(2)).toBe(false);
    }
  });

  test('is recorded in the game', () => {
    const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    for (let i = 0; i < 60; i++) sim.step(DT);
    const cop = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent, ActiveComponent)[0];
    const { vehicle } = sim.ecs.requireComponent(cop, KinematicBodyComponent);
    if (!vehicle) throw new Error('no car');
    vehicle.health = 0;
    vehicle.disabledTimer = 5;
    for (let i = 0; i < 60; i++) sim.step(DT);
    expect(sim.ecs.requireComponent(cop, PoliceBrainComponent).wrecked).toBe(true);
    const replay = new RaceReplayPlayer(sim.raceReplay.buildRecording());
    const slots = replay.getRoster().filter((r) => r.role === 'police').map((r) => r.slot);
    expect(slots.length).toBeGreaterThan(0);
    replay.seek(0.5);
    expect(slots.filter((s) => replay.isWrecked(s)).length).toBe(0);
    replay.seek(replay.durationSec);
    expect(slots.filter((s) => replay.isWrecked(s)).length).toBe(1);
  });

  test('looks like one: dark, its nose in, smoking; and as before once whole', () => {
    const world = new ECSWorld();
    const mesh = {} as GPUMesh;
    const id = spawnRemoteCar(world, { body: mesh, wheel: mesh, texture: {} as WebGLTexture }, { peerId: 'a', name: 'Unit', color: [0.2, 0.4, 0.6], tint: [0.2, 0.4, 0.6, 1] });
    const remote = world.requireComponent(id, RemoteVehicleComponent);
    remote.vehicleId = 'police_cruiser';
    const puffs = () => {
      let n = 0;
      replayWreckSmoke(world, { x: 0, z: 0 }, () => n++, () => 0);
      return n;
    };
    showDamage(remote, [0.1, 0.3, 0, 0], false);
    expect([...remote.renderItems[0].tint].slice(0, 3)).toEqual([0.2, 0.4, 0.6]);
    expect(remote.renderItems[0].deform).toEqual([0.1, 0.3, 0, 0]);
    expect(puffs()).toBe(0);
    showDamage(remote, [0.1, 0.3, 0, 0], true);
    expect(remote.wrecked).toBe(true);
    expect(remote.renderItems[0].tint[1]).toBeLessThan(0.2);
    expect(remote.renderItems[0].deform?.[0]).toBeGreaterThan(0.5);
    expect(puffs()).toBe(1);
    showDamage(remote, [0, 0, 0, 0], false);
    expect(remote.renderItems[0].tint[1]).toBe(0.4);
    expect(puffs()).toBe(0);
  });
});
