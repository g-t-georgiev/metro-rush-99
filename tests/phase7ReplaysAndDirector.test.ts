import { describe, expect, test } from 'bun:test';
import type { AgentPhysicsBody } from '@metro/sim/engine/physics';
import { quat, vec3 } from '@metro/sim/engine/math';
import {
  decodeFloat16,
  encodeFloat16,
  packDeformByte,
  packSmallestThreeQuat,
  packUint8SignedAngle,
  packUint8Unit,
  packUint8WrappedAngle,
  REPLAY_MASK_POS,
  unpackDeformByte,
  unpackSmallestThreeQuat,
  unpackUint8SignedAngle,
  unpackUint8Unit,
  unpackUint8WrappedAngle,
} from '@metro/sim/sim/replayCodec';
import {
  DEFAULT_REPLAY_HZ,
  MAX_REPLAY_CARS,
  MAX_REPLAY_DURATION_SEC,
  RaceReplayPlayer,
  RaceReplayRecorder,
  type ReplayCarSampleInput,
} from '@metro/sim/sim/raceReplay';
import { HelicopterComponent } from '@metro/sim/ecs/components';
import { indexReplayFrames } from '@metro/sim/sim/replayFrames';
import { ReplayCameraDirector } from '@metro/sim/sim/replayDirector';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { Simulation } from '@metro/sim/sim/Simulation';
import { MIDTOWN_LEVEL } from './midtown';

function makeSample(slot: number, t: number, speed = 28): ReplayCarSampleInput {
  const yaw = Math.sin(t * 0.4 + slot * 0.3) * 0.7;
  const pitch = Math.sin(t * 1.1) * 0.04;
  const q = quat.fromEulerYXZ(quat.identity(), yaw, pitch, 0);
  const dist = t * speed + slot * 4.5;
  return {
    slot,
    x: Math.sin(yaw) * dist,
    y: 0.45 + Math.max(0, Math.sin(t * 0.9 + slot) * 0.12),
    z: Math.cos(yaw) * dist,
    qx: q.x,
    qy: q.y,
    qz: q.z,
    qw: q.w,
    vx: Math.sin(yaw) * speed,
    vy: 0,
    vz: Math.cos(yaw) * speed,
    avx: 0,
    avy: Math.cos(t * 0.4) * 0.25,
    avz: 0,
    steerRad: Math.sin(t * 1.5) * 0.38,
    wheelSpinRad: (t * speed) / 0.34,
    suspension: [0.35, 0.36, 0.34, 0.35],
    deformLevels: [0, 0.33, 0, 0.67],
    braking: slot % 3 === 1,
    drifting: slot === 0 && t > 2.0 && t < 3.0,
    airborne: false,
    detachedFrontBumper: t > 4.0,
    detachedRearBumper: false,
    detachedSpoiler: false,
    detachedHood: false,
    headlightsOn: true,
  };
}

describe('Phase 7: Bit-Packed Replay Codec', () => {
  test('IEEE-754 float16 encode/decode round-trip stays within tolerance and clamps overflow', () => {
    const values = [0, -0, 0.015, -1.25, 18.75, 124.5, -2450, 65504];
    for (const v of values) {
      const f16 = encodeFloat16(v);
      const dec = decodeFloat16(f16);
      const tol = Math.max(0.002, Math.abs(v) * 0.002);
      expect(Math.abs(dec - v)).toBeLessThanOrEqual(tol);
    }
    // Extreme values must clamp rather than turn into Infinity
    expect(Number.isFinite(decodeFloat16(encodeFloat16(999_999)))).toBe(true);
    expect(Number.isFinite(decodeFloat16(encodeFloat16(-999_999)))).toBe(true);
  });

  test('smallest-three quaternion packs arbitrary 3D orientations into 32 bits under 0.004 rad error', () => {
    const testRotations: Array<[number, number, number]> = [
      [0, 0, 0],
      [1.57, 0.12, -0.08],
      [-2.85, -0.4, 0.25],
      [3.14, 0.9, -0.7],
      [0.42, 1.35, 1.1],
    ];
    for (const [yaw, pitch, roll] of testRotations) {
      const src = quat.fromEulerYXZ(quat.identity(), yaw, pitch, roll);
      const packed = packSmallestThreeQuat(src.x, src.y, src.z, src.w);
      expect(packed).toBeGreaterThanOrEqual(0);
      expect(packed).toBeLessThanOrEqual(0xffffffff);
      const dst = unpackSmallestThreeQuat(packed);
      const dot = Math.abs(src.x * dst.x + src.y * dst.y + src.z * dst.z + src.w * dst.w);
      const angularErr = 2 * Math.acos(Math.min(1, dot));
      expect(angularErr).toBeLessThan(0.004);
    }
  });

  test('8-bit wheel, steer, suspension, and corner deform packers round-trip cleanly', () => {
    expect(Math.abs(unpackUint8SignedAngle(packUint8SignedAngle(-0.42)) - -0.42)).toBeLessThan(0.015);
    expect(Math.abs(unpackUint8WrappedAngle(packUint8WrappedAngle(Math.PI * 1.4)) - Math.PI * 1.4)).toBeLessThan(0.03);
    expect(Math.abs(unpackUint8Unit(packUint8Unit(0.62)) - 0.62)).toBeLessThan(0.01);

    const outDeform: [number, number, number, number] = [0, 0, 0, 0];
    unpackDeformByte(packDeformByte([0, 0.34, 0.67, 1.0]), outDeform);
    expect(outDeform[0]).toBeCloseTo(0, 2);
    expect(outDeform[1]).toBeCloseTo(1 / 3, 2);
    expect(outDeform[2]).toBeCloseTo(2 / 3, 2);
    expect(outDeform[3]).toBeCloseTo(1, 2);
  });
});

describe('Phase 7: Hybrid RaceReplayRecorder & RaceReplayPlayer', () => {
  test('encodes multi-car race streams with high delta compression, idle skip masks, and discrete events', () => {
    const rec = new RaceReplayRecorder(20);
    const roster = [
      { slot: 0, vehicleId: 'kestrel_gt', name: 'Player', color: [1, 0.2, 0.1] as [number, number, number], role: 'player' as const },
      { slot: 1, vehicleId: 'stallion_v8', name: 'Rival 1', color: [0.2, 0.5, 1] as [number, number, number], role: 'rival' as const },
      { slot: 2, vehicleId: 'city_sedan', name: 'Traffic', color: [0.6, 0.6, 0.6] as [number, number, number], role: 'traffic' as const },
    ];
    rec.startSession('midtown', 'cruise', 0, roster);

    for (let f = 0; f < 160; f++) {
      const t = f / 20;
      rec.recordInputStep({ throttle: 0.9, brake: 0, steer: Math.sin(t) * 0.25, handbrake: false }, false, 3);
      // Slot 2 stays completely idle so delta bitmask skips redundant fields after frame 0.
      const s0 = makeSample(0, t, 30);
      const s1 = makeSample(1, t, 26);
      const s2 = makeSample(2, 0, 0);
      rec.captureKeyFrame(t, [s0, s1, s2]);
      if (f === 45) rec.recordEvent(t, 'gearShift', 0, s0.x, s0.y, s0.z, 1.0, 3);
      if (f === 60) rec.recordEvent(t, 'collision', 0, s0.x, s0.y, s0.z, 1.2, 0);
      if (f === 90) rec.recordEvent(t, 'exhaustBackfire', 0, s0.x, s0.y, s0.z, 0.9, 0);
    }

    const fp = rec.getMemoryFootprint();
    expect(fp.frameCount).toBe(160);
    expect(fp.compressionRatio).toBeGreaterThanOrEqual(3.0);

    const recording = rec.buildRecording();
    expect(recording.events.length).toBe(3);

    const player = new RaceReplayPlayer(recording);
    player.seek(2.5);
    const pose0 = player.getCarPose(0);
    const expected0 = makeSample(0, 2.5, 30);
    expect(pose0).not.toBeNull();
    expect(Math.hypot(pose0!.position.x - expected0.x, pose0!.position.y - expected0.y, pose0!.position.z - expected0.z)).toBeLessThan(0.03);
    expect(pose0!.drifting).toBe(true);

    // Seek to end then play in reverse and verify events emit in reverse temporal order
    player.seek(4.8);
    player.playbackSpeed = -2;
    player.playing = true;
    const reverseEvents: string[] = [];
    for (let step = 0; step < 30; step++) {
      const res = player.stepPlayback(0.05);
      for (const ev of res.events) reverseEvents.push(ev.tag);
    }
    expect(reverseEvents).toContain('exhaustBackfire');
    expect(reverseEvents).toContain('collision');
    expect(reverseEvents).toContain('gearShift');
    expect(reverseEvents.indexOf('exhaustBackfire')).toBeLessThan(reverseEvents.indexOf('collision'));
    expect(reverseEvents.indexOf('collision')).toBeLessThan(reverseEvents.indexOf('gearShift'));
  });

  test('20-car 10-minute session at 20 Hz stays compact in contiguous TypedArray memory with fast random seek', () => {
    const rec = new RaceReplayRecorder(DEFAULT_REPLAY_HZ);
    const roster = Array.from({ length: MAX_REPLAY_CARS }, (_, slot) => ({
      slot,
      vehicleId: 'kestrel_gt',
      name: `Car ${slot}`,
      color: [0.5, 0.5, 0.5] as [number, number, number],
      role: slot === 0 ? ('player' as const) : ('traffic' as const),
    }));
    rec.startSession('midtown', 'circuit_1', 0, roster);

    const sample: ReplayCarSampleInput[] = Array.from({ length: MAX_REPLAY_CARS }, (_, slot) => ({
      slot,
      x: slot * 5,
      y: 0.4,
      z: 0,
      qx: 0,
      qy: 0,
      qz: 0,
      qw: 1,
      vx: slot < 6 ? 25 : 0,
      vy: 0,
      vz: 0,
      avx: 0,
      avy: 0,
      avz: 0,
      steerRad: 0,
      wheelSpinRad: 0,
      suspension: [0.35, 0.35, 0.35, 0.35],
      deformLevels: [0, 0, 0, 0],
      braking: false,
      drifting: false,
      airborne: false,
      detachedFrontBumper: false,
      detachedRearBumper: false,
      detachedSpoiler: false,
      detachedHood: false,
      headlightsOn: false,
    }));

    const totalFrames = MAX_REPLAY_DURATION_SEC * DEFAULT_REPLAY_HZ; // 12,000 frames (10 min @ 20 Hz)
    for (let f = 0; f < totalFrames; f++) {
      const t = f / DEFAULT_REPLAY_HZ;
      for (let slot = 0; slot < 6; slot++) {
        sample[slot].x += 1.25;
        sample[slot].wheelSpinRad += 0.3;
      }
      rec.recordInputStep({ throttle: 0.85, brake: 0, steer: 0, handbrake: false }, false, 4);
      rec.captureKeyFrame(t, sample);
    }

    const fp = rec.getMemoryFootprint();
    expect(fp.frameCount).toBe(totalFrames);
    expect(fp.totalBytes).toBeLessThan(8 * 1024 * 1024); // Compact < 8 MB for 240,000 car-frames!
    expect(fp.compressionRatio).toBeGreaterThanOrEqual(4.0);

    const player = new RaceReplayPlayer(rec.buildRecording());
    const tStart = performance.now();
    for (let k = 0; k < 50; k++) {
      player.seek((k / 50) * MAX_REPLAY_DURATION_SEC);
    }
    const elapsedMs = performance.now() - tStart;
    expect(elapsedMs).toBeLessThan(250);
    const car0End = player.getCarPose(0);
    expect(car0End).not.toBeNull();
    expect(car0End!.position.x).toBeGreaterThan(10_000);
  });

  test('keeps the last minutes of a longer drive, and all that belongs to them', () => {
    expect(REPLAY_MASK_POS).toBe(1);
    const rec = new RaceReplayRecorder(20);
    rec.startSession('midtown', 'cruise', 0, [
      { slot: 0, vehicleId: 'kestrel_gt', name: 'Player', color: [1, 0, 0], role: 'player' },
    ]);
    const car = { position: vec3.create(77, 0, 0), headingRad: 0 } as unknown as AgentPhysicsBody;
    const heli = new HelicopterComponent();
    const total = MAX_REPLAY_DURATION_SEC + 95;
    const cut = total - MAX_REPLAY_DURATION_SEC;
    const at = (t: number) => ({ ...makeSample(0, 0), x: t * 3 });
    // One car wrecked long ago and still so, one repaired since; a parked car that has not moved since the start.
    rec.recordEvent(5, 'wrecked', 1, 0, 0, 0);
    rec.recordEvent(6, 'wrecked', 2, 0, 0, 0);
    rec.recordEvent(30, 'repaired', 2, 0, 0, 0);
    rec.recordEvent(40, 'collision', 0, 0, 0, 0);
    rec.recordEvent(total - 10, 'collision', 0, 0, 0, 0);
    rec.recordParkedCar(0, 4, car, true, false);
    for (let i = 0; i <= total * 20; i++) {
      const t = i / 20;
      heli.phase = t > 20 ? 'over' : 'away';
      heli.x = t;
      rec.recordHelicopter(t, heli);
      for (let k = 0; k < 3; k++) rec.recordInputStep({ throttle: 1, brake: 0, steer: Math.sin(t), handbrake: false }, false, 3);
      expect(rec.captureKeyFrame(t, [at(t)])).toBe(true);
    }
    // Never much more than what it is for.
    expect(rec.recordedFrameCount).toBeLessThan((MAX_REPLAY_DURATION_SEC + 40) * 20);

    const kept = rec.buildRecording();
    expect(kept.durationSec).toBeLessThanOrEqual(MAX_REPLAY_DURATION_SEC);
    expect(kept.durationSec).toBeGreaterThan(MAX_REPLAY_DURATION_SEC - 2.1);
    expect(kept.frameTimes[0]).toBe(0);
    const from = total - kept.durationSec;
    expect(from).toBeGreaterThanOrEqual(cut);
    // It reads as a file from anybody has to.
    const index = indexReplayFrames(kept.keyframeBytes, 1)!;
    expect(index.frameCount).toBe(kept.frameCount);
    expect(index.rawCarFrameCount).toBe(kept.rawCarFrameCount);
    expect(index.anchors.map((a) => [a.frameIndex, a.byteOffset])).toEqual(kept.anchors.map((a) => [a.frameIndex, a.byteOffset]));
    const player = new RaceReplayPlayer(kept);
    const seen = new HelicopterComponent();
    const parked = { x: 0, y: 0, z: 0, headingRad: 0, driving: false };
    for (const t of [0, 1.23, 100, kept.durationSec / 2, kept.durationSec]) {
      player.seek(t);
      expect(player.getCarPose(0)!.position.x).toBeCloseTo((from + t) * 3, 1);
      player.showHelicopter(seen);
      expect(seen.x).toBeCloseTo(from + t, 0);
      expect(player.parkedCar(4, parked) && parked.x).toBe(77);
      expect([player.isWrecked(1), player.isWrecked(2)]).toEqual([true, false]);
    }
    expect(kept.events.filter((e) => e.tag === 'collision').map((e) => Math.round(e.timeSec))).toEqual([Math.round(total - 10 - from)]);
    let steps = 0;
    for (let i = 0; i < kept.inputs.length; i += 5) steps += kept.inputs[i];
    expect(Math.abs(steps / 60 - kept.durationSec)).toBeLessThan(0.2);
  });

  test('begins at the start of a drive that is short enough', () => {
    const rec = new RaceReplayRecorder(20);
    rec.startSession('midtown', 'cruise', 50, [{ slot: 0, vehicleId: 'kestrel_gt', name: 'Player', color: [1, 0, 0], role: 'player' }]);
    for (let i = 0; i <= 600; i++) rec.captureKeyFrame(50 + i / 20, [makeSample(0, i / 20)]);
    const kept = rec.buildRecording();
    expect([kept.frameCount, kept.durationSec]).toEqual([601, 30]);
  });
});

describe('Phase 7: AI Broadcast Camera Director & Headless Simulation Integration', () => {
  test('ReplayCameraDirector selects helicopter on jumps/packs, drift on high slip, and respects shot hysteresis', () => {
    const director = new ReplayCameraDirector();
    director.setMode('auto');

    const basePose = {
      active: true,
      slot: 0,
      position: vec3.create(0, 0.5, 0),
      rotation: quat.identity(),
      velocity: vec3.create(0, 0, 44),
      angularVelocity: vec3.create(0, 0, 0),
      steerRad: 0,
      wheelSpinRad: 0,
      suspension: [0.35, 0.35, 0.35, 0.35] as [number, number, number, number],
      deformLevels: [0, 0, 0, 0] as [number, number, number, number],
      braking: false,
      drifting: false,
      airborne: false,
      detachedFrontBumper: false,
      detachedRearBumper: false,
      detachedSpoiler: false,
      detachedHood: false,
      headlightsOn: true,
    };

    // High-speed straight initially locks bumper or trackside, and holds against short spikes (< MIN_SHOT_HOLD_SEC).
    const s0 = director.update({ timeSec: 0, dt: 1 / 60, focusPose: basePose });
    expect(['bumper', 'trackside']).toContain(s0.shot);

    // Brief drift spike at 0.5s should NOT strobe cut immediately before MIN_SHOT_HOLD_SEC (2.4s)
    const driftPose = { ...basePose, drifting: true, angularVelocity: vec3.create(0, 1.1, 0) };
    const sEarly = director.update({ timeSec: 0.5, dt: 0.5, focusPose: driftPose });
    expect(sEarly.shot).toBe(s0.shot);

    // After hysteresis hold expires, sustained drift triggers dynamic drift fender angle
    const sDrift = director.update({ timeSec: 3.0, dt: 0.1, focusPose: driftPose });
    expect(sDrift.shot).toBe('drift');

    // Airborne jump after hold triggers helicopter aerial tracking above street height
    const jumpPose = {
      ...basePose,
      position: vec3.create(10, 4.2, 120),
      airborne: true,
      drifting: false,
    };
    const sHeli = director.update({
      timeSec: 6.2,
      dt: 0.1,
      focusPose: jumpPose,
      groundHeightAt: () => 0,
    });
    expect(sHeli.shot).toBe('helicopter');
    expect(sHeli.position.y).toBeGreaterThan(10);

    // Drama reaction cut triggers helicopter even during hysteresis once 1s has elapsed
    director.reset();
    director.update({ timeSec: 0, dt: 0.05, focusPose: basePose });
    const sDrama = director.update({
      timeSec: 1.3,
      dt: 0.05,
      focusPose: basePose,
      recentDramaAgeSec: 0.25,
    });
    expect(sDrama.shot).toBe('helicopter');
  });

  test('Simulation records live player + AI keyframes and discrete events seamlessly during driving', () => {
    const sim = new Simulation({ level: MIDTOWN_LEVEL, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0.15, handbrake: false });
    for (let i = 0; i < 120; i++) {
      sim.step(1 / 60);
    }

    expect(sim.raceReplay.recordedFrameCount).toBeGreaterThanOrEqual(35);
    expect(sim.raceReplay.currentDurationSec).toBeGreaterThan(1.5);
    expect(sim.raceReplay.carCount).toBeGreaterThanOrEqual(1);

    const recording = sim.raceReplay.buildRecording();
    const player = new RaceReplayPlayer(recording);
    player.seek(1.0);
    const pPose = player.getCarPose(0);
    expect(pPose).not.toBeNull();
    expect(Math.hypot(pPose!.velocity.x, pPose!.velocity.z)).toBeGreaterThan(2);
  });
});
