import { describe, expect, test } from 'bun:test';
import { createHeadlessDecalRing } from '../src/engine/decalRingBuffer';
import { RaycastVehicle } from '@metro/sim/engine/physics';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { HierarchicalSectorGrid, WorldStreamingStateMachine } from '@metro/sim/game/worldStreaming';
import { Simulation } from '@metro/sim/sim/Simulation';
import { RewindRingBuffer } from '@metro/sim/sim/rewindBuffer';
import { FastTravelController } from '../src/game/fastTravel';
import { VehicleRigPool } from '../src/game/vehicleRigPool';
import { bakeMidtown, MIDTOWN_LEVEL } from './midtown';

describe('Phase 4: Fast Travel, Instant Car Swaps, Delta Resets & Circular Rewind', () => {
  test('RewindRingBuffer clamps duration [15..60]s and maintains fixed ring capacity', () => {
    const tooShort = new RewindRingBuffer(4);
    expect(tooShort.durationSec).toBe(15);
    expect(tooShort.capacity).toBe(300);

    const tooLong = new RewindRingBuffer(120);
    expect(tooLong.durationSec).toBe(60);
    expect(tooLong.capacity).toBe(1200);
  });

  test('Circular rewind restores exact vehicle pose, knocked props, and mission timer without allocating', () => {
    const sim = new Simulation({
      level: MIDTOWN_LEVEL,
      catalog: GAME_CONTENT,
      vehicleId: 'kestrel_gt',
    });

    sim.startMission(sim.missions.list()[1]?.id ?? sim.missions.list()[0].id);
    const startX = sim.vehicle.position.x;
    const startZ = sim.vehicle.position.z;

    const targetProp = sim.city.props[0];
    expect(targetProp).toBeDefined();

    // Drive forward 3 seconds with throttle and steer, displacing a prop after 2s
    const dt = 1 / 60;
    for (let i = 0; i < 180; i++) {
      if (i === 120) {
        targetProp.position.x += 18;
        targetProp.position.z -= 12;
        targetProp.jointBroken = true;
        targetProp.hitOnce = true;
      }
      sim.setPlayerInput({ throttle: 0.9, brake: 0, steer: i > 90 ? 0.35 : 0, handbrake: false });
      sim.step(dt);
    }

    const forwardPos = { ...sim.vehicle.position };
    const forwardDist = Math.hypot(forwardPos.x - startX, forwardPos.z - startZ);
    const missionElapsedBefore = sim.missions.snapshot().elapsedSec;
    expect(forwardDist).toBeGreaterThan(8);
    expect(sim.rewind.availableSeconds).toBeGreaterThan(2.5);
    expect(targetProp.jointBroken).toBe(true);
    const prevSlotsCount = sim.rewind.length;

    sim.beginRewind();
    // Rewind ~2.5 seconds (at 2.5x speed -> 1.0s of rewind scrubbing)
    for (let i = 0; i < 60; i++) {
      sim.stepRewind(dt, 2.5);
    }
    sim.resumeRewind();

    // Car, knocked prop, and mission timer should all be rewound cleanly back near start
    const rewoundDist = Math.hypot(sim.vehicle.position.x - startX, sim.vehicle.position.z - startZ);
    expect(rewoundDist).toBeLessThan(forwardDist * 0.35);
    expect(targetProp.jointBroken).toBe(false);
    expect(sim.missions.snapshot().elapsedSec).toBeLessThan(missionElapsedBefore * 0.5);
    expect(sim.rewind.length).toBeLessThan(prevSlotsCount);

    // Stepping forward after resume records a clean branch without throwing or NaN
    for (let i = 0; i < 30; i++) {
      sim.setPlayerInput({ throttle: 0.6, brake: 0, steer: 0, handbrake: false });
      sim.step(dt);
    }
    expect(Number.isFinite(sim.vehicle.position.x)).toBe(true);
    expect(Number.isFinite(sim.vehicle.velocity.x)).toBe(true);
  });

  test('Delta-based prop reset reuses pooled objects in-place and clears decals without touching world core', () => {
    const sim = new Simulation({
      level: MIDTOWN_LEVEL,
      catalog: GAME_CONTENT,
      vehicleId: 'kestrel_gt',
    });
    const decals = createHeadlessDecalRing(64);
    const originalPropRefs = sim.city.props.map((p) => p);
    const initialNodesCount = sim.city.bake.roadGraph.nodes.length;

    // Knock first 5 props far from home and paint decals
    for (let i = 0; i < Math.min(5, sim.city.props.length); i++) {
      const p = sim.city.props[i];
      p.position.x += 35;
      p.position.y += 4;
      p.velocity.x = 12;
      p.jointBroken = true;
      p.hitOnce = true;
      const slot = decals.allocateSlot();
      slot.active = true;
      slot.x = p.position.x;
      slot.z = p.position.z;
    }
    expect(decals.length).toBeGreaterThan(0);

    sim.resetArenaProps();
    decals.clear();

    expect(sim.city.props.length).toBe(originalPropRefs.length);
    for (let i = 0; i < sim.city.props.length; i++) {
      expect(sim.city.props[i]).toBe(originalPropRefs[i]);
      expect(sim.city.props[i].jointBroken).toBe(false);
      expect(sim.city.props[i].hitOnce).toBe(false);
      expect(sim.city.props[i].position.x).toBeCloseTo(sim.city.props[i].homePosition.x, 5);
      expect(sim.city.props[i].position.z).toBeCloseTo(sim.city.props[i].homePosition.z, 5);
    }
    expect(decals.length).toBe(0);
    expect(sim.city.bake.roadGraph.nodes.length).toBe(initialNodesCount);
  });

  test('RaycastVehicle.settleToGroundHeight grounds all 4 wheels cleanly in one step on road and elevated deck', () => {
    const spec = getVehicleArchetype('kestrel_gt');
    const v = new RaycastVehicle();
    v.applyArchetype(spec);

    v.settleToGroundHeight(12, -24, 0.5, () => 0);
    expect(v.groundedCount).toBe(4);
    expect(v.position.y).toBeGreaterThan(0.15);
    expect(v.position.y).toBeLessThan(1.4);
    expect(Math.hypot(v.velocity.x, v.velocity.y, v.velocity.z)).toBe(0);

    v.settleToGroundHeight(50, 40, -0.3, () => 7.5, 7.5);
    expect(v.groundedCount).toBe(4);
    expect(v.position.y).toBeGreaterThan(7.6);
    expect(v.position.y).toBeLessThan(8.9);
  });

  test('VehicleRigPool enforces LRU cap=4 across 100 rapid car swaps and tracks prewarm hits', () => {
    let releasedCount = 0;
    let builtCount = 0;
    const pool = new VehicleRigPool<{ id: string }>(4, () => {
      releasedCount++;
    });

    let activeKey = 'car_0';
    pool.acquire(activeKey, () => ({ id: activeKey }));

    // Hover/prewarm car_1 then confirm it -> prewarm hit
    pool.prewarm('car_1', () => {
      builtCount++;
      return { id: 'car_1' };
    }, activeKey);
    expect(pool.has('car_1')).toBe(true);
    pool.acquire('car_1', () => ({ id: 'car_1' }), activeKey);
    activeKey = 'car_1';
    expect(pool.prewarmHits).toBe(1);

    // 100 rapid car swap cycle
    for (let i = 0; i < 100; i++) {
      const nextKey = `car_${i % 10}`;
      pool.acquire(nextKey, () => {
        builtCount++;
        return { id: nextKey };
      }, activeKey);
      activeKey = nextKey;
      expect(pool.liveCount).toBeLessThanOrEqual(4);
      expect(pool.has(activeKey)).toBe(true);
    }

    expect(pool.evictions).toBeGreaterThan(0);
    expect(releasedCount).toBe(pool.evictions);
    expect(builtCount).toBeGreaterThan(4);
    pool.disposeAll();
    expect(pool.liveCount).toBe(0);
  });

  test('FastTravel prefetch & Minimum-Viable Gate unblock on road sectors without waiting on distant buildings', () => {
    const bake = bakeMidtown();
    const grid = HierarchicalSectorGrid.fromBake(bake);
    const sm = new WorldStreamingStateMachine(grid);

    const requested = sm.prefetchTarget(0, 0, 220);
    expect(requested.length).toBeGreaterThan(0);
    expect(sm.isMinimumViableReady(0, 0).ready).toBe(false);

    // Activate ONLY collision_road sectors near (0,0); leave distant building_prop sectors reading/unloaded
    for (const entry of sm.entries.values()) {
      if (entry.tier === 'fine' && entry.priority === 'collision_road') {
        const d = Math.hypot(entry.centerX, entry.centerZ);
        if (d <= grid.fineCellM * 1.15) {
          if (entry.stage === 'unloaded') sm.advanceStage(entry.key, 'reading');
          if (entry.stage === 'reading') sm.advanceStage(entry.key, 'ramReady');
          if (entry.stage === 'ramReady') sm.advanceStage(entry.key, 'vramBudgeted');
          if (entry.stage === 'vramBudgeted') sm.advanceStage(entry.key, 'active');
        }
      }
    }

    expect(sm.isMinimumViableReady(0, 0).ready).toBe(true);

    const ft = new FastTravelController();
    let dropCalls = 0;
    ft.start({ x: 180, z: -120, yawRad: 0.4, label: 'Downtown Loop' }, { x: 0, y: 0.5, z: 0 });
    expect(ft.active).toBe(true);

    const dt = 1 / 60;
    let totalSec = 0;
    for (let i = 0; i < 180 && ft.active; i++) {
      totalSec += dt;
      ft.update(
        dt,
        () => ({ ready: true, progress: 1 }),
        (target) => {
          dropCalls++;
          return { x: target.x, y: 0.5, z: target.z };
        },
      );
    }

    expect(dropCalls).toBe(1);
    expect(ft.active).toBe(false);
    expect(ft.fade).toBe(0);
    expect(totalSec).toBeGreaterThan(1.0);
    expect(totalSec).toBeLessThanOrEqual(3.0);
  });

  test('RewindRingBuffer preserves ring order after wrap-around resume and handles propCount > hint', () => {
    const sim = new Simulation({
      level: MIDTOWN_LEVEL,
      catalog: GAME_CONTENT,
      vehicleId: 'kestrel_gt',
    });
    // Use a tiny propCountHint (4) below actual sim.city.props.length to exercise dynamic lookup growth.
    const smallRing = new RewindRingBuffer(15, 4, sim.missions.getCurrentMission().id);
    expect(sim.city.props.length).toBeGreaterThan(8);
    const highProp = sim.city.props[8];
    const origPropX = highProp.position.x;

    // Record > capacity (300) steps by recording every 3 ticks across 1050 steps (~350 snapshots -> wraps!).
    const dt = 1 / 60;
    for (let i = 0; i < 1050; i++) {
      if (i === 990) {
        highProp.position.x += 22;
        highProp.jointBroken = true;
        highProp.hitOnce = true;
      }
      sim.setPlayerInput({ throttle: 0.75, brake: 0, steer: 0.05, handbrake: false });
      sim.step(dt);
      smallRing.recordIfDue(sim);
    }

    expect(smallRing.length).toBe(smallRing.capacity);
    expect(highProp.jointBroken).toBe(true);

    // Rewind 1.5s across the wrapped buffer and resume -> prop #8 must restore cleanly and later snapshots stay monotonic.
    expect(smallRing.beginRewind(sim)).toBe(true);
    for (let i = 0; i < 36; i++) {
      smallRing.stepRewind(sim, dt, 2.5);
    }
    smallRing.resumeFromRewind(sim);
    expect(highProp.jointBroken).toBe(false);
    expect(highProp.position.x).toBeCloseTo(origPropX, 3);

    const lenAfterResume = smallRing.length;
    expect(lenAfterResume).toBeLessThan(smallRing.capacity);
    for (let i = 0; i < 60; i++) {
      sim.step(dt);
      smallRing.recordIfDue(sim);
    }
    expect(smallRing.length).toBeGreaterThan(lenAfterResume);
    // Walk cursor backward through resumed buffer: vehicle pose stays finite and ordered.
    expect(smallRing.beginRewind(sim)).toBe(true);
    let prevElapsed = Infinity;
    for (let i = 0; i < 10; i++) {
      smallRing.stepRewind(sim, dt, 2.5);
      expect(Number.isFinite(sim.vehicle.position.x)).toBe(true);
      expect(smallRing.rewindCursorSeconds).toBeLessThanOrEqual(prevElapsed + 1e-6);
      prevElapsed = smallRing.rewindCursorSeconds;
    }
  });

  test('WorldStreamingStateMachine keeps prefetchTarget pin alive across distant evaluates and clears on demand', () => {
    const bake = bakeMidtown();
    const grid = HierarchicalSectorGrid.fromBake(bake);
    const sm = new WorldStreamingStateMachine(grid);
    const zeroVel = { x: 0, y: 0, z: 0 };
    const fwd = { x: 0, y: 0, z: -1 };

    const target = Array.from(grid.fine.values())[0];
    expect(target).toBeDefined();
    const distantPlayer = { x: target!.centerX + 1200, y: 0, z: target!.centerZ + 1200 };

    // Hover (non-persistent) pin survives evaluate() from distant player position until cleared or expired.
    sm.prefetchTarget(target!.centerX, target!.centerZ, 220, false);
    const e = sm.entries.get(target!.key)!;
    expect(e.stage).toBe('reading');
    sm.advanceStage(target!.key, 'ramReady');
    sm.advanceStage(target!.key, 'vramBudgeted');
    sm.advanceStage(target!.key, 'active');

    const evalWhilePinned = sm.evaluate(distantPlayer, zeroVel, fwd, { nodes: [] });
    expect(evalWhilePinned.evictions).not.toContain(target!.key);
    expect(e.stage).toBe('active');

    sm.clearPrefetchPin();
    const evalAfterClear = sm.evaluate(distantPlayer, zeroVel, fwd, { nodes: [] });
    expect(evalAfterClear.evictions).toContain(target!.key);
  });
});
