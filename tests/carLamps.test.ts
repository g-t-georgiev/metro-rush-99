import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '@metro/sim/ecs/components';
import { DEFAULT_KEY_BINDINGS } from '@metro/sim/engine/input/types';
import { vec3 } from '@metro/sim/engine/math';
import type { AgentPhysicsBody } from '@metro/sim/engine/physics';
import { CAR_LAMPS } from '@metro/sim/game/content/carLamps';
import { ribbonTurnSignal, turnSignalAhead } from '@metro/sim/game/trafficRules';
import { VEHICLE_CATALOG } from '@metro/sim/game/vehicles';
import { buildTrackRibbon } from '@metro/sim/sim/racingLine';
import { RaceReplayPlayer, RaceReplayRecorder, type ReplayCarSampleInput } from '@metro/sim/sim/raceReplay';
import { AgentVisualSyncSystem, PoliceLightsSystem } from '../src/ecs/agentVisualSystems';
import { RenderableComponent } from '../src/ecs/presentationComponents';
import { buildRigFromGltfScene } from '../src/engine/gltfLoader';
import { sanitizeBindings } from '../src/engine/input/bindings';
import { type BeaconState, LampKind, lampKindOf } from '../src/engine/lampKinds';
import { generateLodChain } from '../src/engine/lodGenerator';
import { type MeshData, mergeMeshes } from '../src/engine/mesh';
import { buildModularVehicleRig } from '../src/engine/modularVehicleRig';
import type { RenderItem } from '../src/engine/renderer';
import { createVehicleBodyMesh, wheelLayoutOf } from '../src/engine/vehicleMesh';
import { beaconState, PlayerSignals, SignalFlasher } from '../src/game/carSignals';
import { SIGNAL_STORAGE_KEY, SignalPreference } from '../src/game/services/SignalPreference';
import { CHASING, IN_BLOCK, ON_PATROL } from './policeJobs';

/* Play-test: red paint at the back glowed like a brake light, and the bus's amber stripe blinked. */

const bodyOf = (id: string, paint?: [number, number, number]): MeshData => {
  const spec = VEHICLE_CATALOG.find((v) => v.id === id)!;
  return createVehicleBodyMesh(spec.bodyStyle, paint ?? spec.primaryColor, wheelLayoutOf(spec), true);
};

/** The x, y, z and color of every vertex that is this lamp. */
function lampVertices(mesh: MeshData, kind: number): Array<{ x: number; y: number; z: number; r: number; g: number; b: number }> {
  const out = [];
  for (let i = 0; i < mesh.positions.length / 3; i++) {
    if ((mesh.lamps?.[i] ?? 0) !== kind) continue;
    const [x, y, z] = mesh.positions.slice(i * 3);
    const [r, g, b] = mesh.colors.slice(i * 3);
    out.push({ x, y, z, r, g, b });
  }
  return out;
}

describe('lamps are marked in the mesh', () => {
  test('every car has head and rear lamps left and right, at its ends, and front signals', () => {
    for (const { id } of VEHICLE_CATALOG) {
      const mesh = bodyOf(id);
      expect(mesh.lamps?.length, id).toBe(mesh.positions.length / 3);
      for (const [kind, end] of [[LampKind.Head, -1], [LampKind.Rear, 1], [LampKind.Signal, -1]] as const) {
        const lamp = lampVertices(mesh, kind);
        expect(lamp.some((v) => v.x < -0.3) && lamp.some((v) => v.x > 0.3), `${id} ${kind}`).toBe(true);
        expect(lamp.every((v) => v.z * end > 0.7), `${id} ${kind}`).toBe(true);
      }
    }
  });

  test('paint makes no difference: the same lamps on a red, an amber, a green and a white car', () => {
    for (const { id } of VEHICLE_CATALOG) {
      const plain = bodyOf(id, [0.2, 0.7, 0.3]).lamps!;
      for (const paint of [[0.92, 0.12, 0.1], [1, 0.6, 0.12], [0.94, 0.94, 0.94]] as [number, number, number][]) {
        expect(bodyOf(id, paint).lamps, id).toEqual(plain);
      }
    }
  });

  test('only police cars have a roof bar, red on the left and blue on the right', () => {
    for (const { id, roles } of VEHICLE_CATALOG) {
      const mesh = bodyOf(id);
      const [red, blue] = [lampVertices(mesh, LampKind.BeaconRed), lampVertices(mesh, LampKind.BeaconBlue)];
      expect(red.length > 0, id).toBe(roles.includes('police'));
      expect(blue.length > 0, id).toBe(roles.includes('police'));
      expect(red.every((v) => v.x < 0 && v.r > v.b) && blue.every((v) => v.x > 0 && v.b > v.r)).toBe(true);
    }
  });

  test('merging and simpler versions of a mesh keep the marks', () => {
    const mesh = bodyOf('kestrel_gt');
    const plain: MeshData = { ...mesh, lamps: undefined };
    const merged = mergeMeshes([{ mesh: plain, offset: vec3.create() }, { mesh, offset: vec3.create() }]);
    expect(merged.lamps!.slice(0, mesh.lamps!.length).every((k) => k === 0)).toBe(true);
    expect([...merged.lamps!.slice(mesh.lamps!.length)]).toEqual([...mesh.lamps!]);
    const kinds = new Set(mesh.lamps!);
    const { lod1 } = generateLodChain(mesh);
    expect(lod1.lamps!.length).toBe(lod1.positions.length / 3);
    expect(lod1.lamps!.every((k) => kinds.has(k))).toBe(true);
    expect(lampVertices(lod1, LampKind.Rear).length).toBeGreaterThan(0);
  });

  test('an imported model names its lamps', () => {
    expect([lampKindOf('lamp_head_L'), lampKindOf('Lamp Rear.R'), lampKindOf('lamp_signal_fl')]).toEqual([LampKind.Head, LampKind.Rear, LampKind.Signal]);
    expect([lampKindOf('lamp_beacon_red'), lampKindOf('lamp_beacon_blue')]).toEqual([LampKind.BeaconRed, LampKind.BeaconBlue]);
    expect([lampKindOf('hood'), lampKindOf('lamp_post'), lampKindOf('lamp_header')]).toEqual([0, 0, 0]);

    const rig = buildModularVehicleRig(VEHICLE_CATALOG.find((v) => v.id === 'kestrel_gt')!);
    const part = (name: string, lamp: LampKind) => {
      const n = 3;
      const mesh: MeshData = {
        positions: new Float32Array(n * 3), normals: new Float32Array(n * 3), uvs: new Float32Array(n * 2), colors: new Float32Array(n * 3),
        ...(lamp ? { lamps: new Float32Array(n).fill(lamp) } : {}), indices: new Uint16Array([0, 1, 2]), boundingRadius: 0,
      };
      return { name, lamp, mesh, ...(lamp ? {} : { slot: 'chassis_body' as const }), baseColor: [1, 1, 1] as [number, number, number], metallic: 0, roughness: 1 };
    };
    const built = buildRigFromGltfScene('kestrel_gt', 'coupe', { generator: '', nodes: [part('chassis_body', 0), part('lamp_rear_l', LampKind.Rear)] }, rig);
    expect([...built.chassisBody.lamps!]).toEqual([0, 0, 0, 2, 2, 2]);
  });
});

describe('turn signals', () => {
  test('flash from lit, last a moment past the turn and start over when the clock goes back', () => {
    const f = new SignalFlasher();
    const cfg = { flashesPerSec: 2.5, holdSec: 0.7, aheadM: 38 };
    expect(f.lit(1, 10.05, cfg)).toBe(1);
    expect(f.lit(1, 10.3, cfg)).toBe(0);
    expect(f.lit(1, 10.5, cfg)).toBe(1);
    expect(f.lit(0, 10.95, cfg)).toBe(1);
    expect(f.lit(0, 11.25, cfg)).toBe(0);
    expect(f.lit(0, 11.35, cfg)).toBe(0);
    expect(f.lit(-1, 11.4, cfg)).toBe(-1);
    expect(f.lit(0, 3, cfg)).toBe(0);
  });

  test('drivers signal near a corner only, and not where the road just goes on', () => {
    const [corner, right, on] = [{ x: 0, z: 0 }, { x: 50, z: 0 }, { x: 2, z: -50 }];
    expect(turnSignalAhead({ x: 0, z: 20 }, corner, right)).toBe(1);
    expect(turnSignalAhead({ x: 0, z: 20 }, corner, { x: -50, z: 0 })).toBe(-1);
    expect(turnSignalAhead({ x: 0, z: 80 }, corner, right)).toBe(0);
    expect(turnSignalAhead({ x: 0, z: 20 }, corner, on)).toBe(0);
    expect(turnSignalAhead({ x: 0, z: 20 }, corner, undefined)).toBe(0);
  });

  test('racers signal the corners of their line, on the right side', () => {
    const ribbon = buildTrackRibbon([{ x: 0, z: 200 }, { x: 0, z: 0 }, { x: 200, z: 0 }], { closed: false });
    const at = (z: number) => ribbon.samples.findIndex((s) => Math.abs(s.cx) < 3 && s.cz < z);
    expect(ribbonTurnSignal(ribbon, at(120))).toBe(0);
    expect(ribbonTurnSignal(ribbon, at(20))).toBe(1);
    expect(ribbonTurnSignal(ribbon, ribbon.samples.length - 1)).toBe(0);
  });

  function carWorld(brain?: PoliceBrainComponent) {
    const world = new ECSWorld();
    const body: AgentPhysicsBody = { position: vec3.create(), velocity: vec3.create(), mass: 1400, radius: 1.7, stunTimer: 0, headingRad: 0 };
    const steer = new SteeringComponent();
    const item = { worldMatrix: new Float32Array(16), boundingCenter: vec3.create(), tint: [1, 1, 1, 1] } as unknown as RenderItem;
    const id = world.createEntity();
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(body))
      .addComponent(id, SteeringComponent, steer)
      .addComponent(id, ActiveComponent, new ActiveComponent(true))
      .addComponent(id, RenderableComponent, new RenderableComponent([item]));
    if (brain) world.addComponent(id, PoliceBrainComponent, brain);
    world.addRenderSystem(new AgentVisualSyncSystem()).addRenderSystem(new PoliceLightsSystem());
    return { world, steer, item };
  }

  test('a driver without a traffic brain shows the turn it plans; a new target clears it', () => {
    const { world, steer, item } = carWorld();
    steer.seek(0, -10, 10, 3, 6);
    steer.signal = 1;
    world.stepRender(1, 1 / 60, 0);
    expect(item).toMatchObject({ signalState: 1 });
    steer.seek(0, -10, 10, 3, 6);
    expect(steer).toMatchObject({ signal: 0 });
    world.stepRender(1, 1 / 60, 5);
    expect(item).toMatchObject({ signalState: 0 });
  });

  test('a cop in a chase signals nothing but flashes its roof bar by halves', () => {
    const brain = new PoliceBrainComponent();
    const { world, steer, item } = carWorld(brain);
    steer.signal = -1;
    const half = 1 / (CAR_LAMPS.beacon.flashesPerSec * 2);
    const beaconAt = (sec: number): BeaconState => {
      world.stepRender(1, 1 / 60, sec);
      return item.beacon!;
    };
    expect(beaconAt(0)).toBe(0);
    expect(item.signalState).toBe(-1);
    Object.assign(brain, CHASING);
    expect([beaconAt(20), beaconAt(20 + half * 1.5), beaconAt(20 + half * 2.5)].sort()).not.toEqual([0, 0, 0]);
    expect(new Set([beaconAt(20.01), beaconAt(20.01 + half)])).toEqual(new Set([1, 2]));
    expect(item.signalState).toBe(0);
    expect(item.tint).toEqual([1, 1, 1, 1]);
    Object.assign(brain, ON_PATROL);
    Object.assign(brain, IN_BLOCK);
    expect(beaconAt(21)).not.toBe(0);
    brain.wrecked = true;
    expect(beaconAt(22)).toBe(0);
  });

  test('a roof bar never flashes faster than three times a second', () => {
    expect(CAR_LAMPS.beacon.flashesPerSec).toBeLessThanOrEqual(3);
    let changes = 0;
    for (let i = 1; i <= 600; i++) if (beaconState(i / 600, CAR_LAMPS.beacon) !== beaconState((i - 1) / 600, CAR_LAMPS.beacon)) changes++;
    expect(changes).toBeLessThanOrEqual(6);
  });
});

describe("the player's signals", () => {
  const cfg = { onDeg: 8, offDeg: 3, afterSec: 0.3, minKmh: 8, maxKmh: 75 };
  const deg = (d: number) => (d * Math.PI) / 180;
  const drive = (s: PlayerSignals, mode: 'auto' | 'manual', steer: number, kmh: number, sec: number) => {
    for (let t = 0; t < sec; t += 1 / 60) s.step(mode, deg(steer), kmh / 3.6, 1 / 60, cfg);
    return s.wanted;
  };

  test('automatic: on for a corner in town, off when straight, too slow, too fast or reversing', () => {
    const s = new PlayerSignals();
    expect(drive(s, 'auto', 15, 40, 0.1)).toBe(0);
    expect(drive(s, 'auto', 15, 40, 0.4)).toBe(-1);
    expect(drive(s, 'auto', 5, 40, 1)).toBe(-1);
    expect(drive(s, 'auto', 1, 40, 0.1)).toBe(0);
    expect(drive(s, 'auto', -15, 40, 0.5)).toBe(1);
    expect(drive(s, 'auto', 15, 40, 0.05)).toBe(0);
    for (const kmh of [4, 110, -20]) expect(drive(new PlayerSignals(), 'auto', 15, kmh, 1)).toBe(0);
    expect(drive(new PlayerSignals(), 'auto', 5, 40, 1)).toBe(0);
  });

  test('manual: a key sets it, the same key or the end of the turn takes it off', () => {
    const s = new PlayerSignals();
    expect(drive(s, 'manual', 15, 40, 1)).toBe(0);
    s.press(1);
    expect(drive(s, 'manual', 0, 0, 5)).toBe(1);
    s.press(1);
    expect(s.wanted).toBe(0);
    s.press(-1);
    s.press(1);
    expect(drive(s, 'manual', -15, 40, 1)).toBe(1);
    expect(drive(s, 'manual', 0, 40, 0.1)).toBe(0);
  });

  test('the choice is remembered, automatic at first; a key already given away stays where it is', () => {
    const kept = new Map<string, string>();
    const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const preference = new SignalPreference(store);
    expect(preference.load()).toBe('auto');
    preference.save('manual');
    expect([preference.load(), kept.get(SIGNAL_STORAGE_KEY)]).toEqual(['manual', 'manual']);

    expect([DEFAULT_KEY_BINDINGS.signalLeft, DEFAULT_KEY_BINDINGS.signalRight]).toEqual([['Comma'], ['Period']]);
    const { signalLeft: _l, signalRight: _r, ...before } = DEFAULT_KEY_BINDINGS;
    const saved = sanitizeBindings({ ...before, horn: ['Comma'] });
    expect([saved.horn, saved.signalLeft, saved.signalRight]).toEqual([['Comma'], [], ['Period']]);
  });
});

test('a replay keeps which police cars had their roof bar on, and when', () => {
  const rec = new RaceReplayRecorder();
  rec.startSession('midtown', 'm', 0, []);
  const car = (slot: number, beaconOn: boolean): ReplayCarSampleInput => ({
    slot, x: 5, y: 1, z: 5, qx: 0, qy: 0, qz: 0, qw: 1, vx: 0, vy: 0, vz: 0, avx: 0, avy: 0, avz: 0, steerRad: 0, wheelSpinRad: 0,
    suspension: [0, 0, 0, 0], deformLevels: [0, 0, 0, 0], braking: true, drifting: false, airborne: false,
    detachedFrontBumper: false, detachedRearBumper: false, detachedSpoiler: false, detachedHood: false, headlightsOn: true, beaconOn,
  });
  // The car stands still, so that nothing else of it changes.
  for (let t = 0; t <= 6; t += 0.05) rec.captureKeyFrame(t, [car(0, false), car(1, t > 2 && t < 4)]);
  const replay = new RaceReplayPlayer(rec.buildRecording());
  for (const [at, lit] of [[1, false], [3, true], [5, false], [3.5, true]] as const) {
    replay.seek(at);
    expect(replay.getCarPose(1)).toMatchObject({ beaconOn: lit, headlightsOn: true, braking: true });
    expect(replay.getCarPose(0)?.beaconOn).toBe(false);
  }
});
