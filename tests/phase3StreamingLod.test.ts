import { describe, expect, test } from 'bun:test';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import {
  COARSE_SECTOR_FACTOR,
  computeStreamingLookahead,
  DEFAULT_LOD_CROSSFADE,
  DEFAULT_STREAMING_RADII,
  evaluateLodCrossfade,
  FINE_SECTOR_SIZE_M,
  HierarchicalSectorGrid,
  ObjectPool,
  RingBuffer,
  STREAMING_PRIORITY_ORDER,
  WorldStreamingStateMachine,
} from '@metro/sim/game/worldStreaming';
import { GpuResourceTracker } from '../src/engine/gpuResources';
import { GpuUploadBudget } from '../src/engine/gpuUploadBudget';
import { desiredMipTierForDistance } from '../src/engine/mipStreamer';
import { StreamingWorkerClient } from '../src/engine/streamingWorker';
import { createHeadlessDecalRing } from '../src/engine/decalRingBuffer';
import { createBoxMesh } from '../src/engine/mesh';
import {
  buildClipmapGroundMeshes,
  buildHorizonSkylineMesh,
  buildHlodClusterMesh,
  buildPieceCpuMesh,
} from '../src/game/worldStreamingRuntime';
import { MIDTOWN_LEVEL } from './midtown';

describe('Phase 3: Hierarchical Open-World Streaming & Memory Pools', () => {
  const bake = bakeLevel(MIDTOWN_LEVEL, GAME_CONTENT);

  test('partitions city bake into 160m fine sectors grouped into 2x2 coarse HLOD clusters', () => {
    const grid = HierarchicalSectorGrid.fromBake(bake);
    expect(grid.fine.size).toBeGreaterThan(4);
    expect(grid.coarse.size).toBeGreaterThan(0);
    expect(grid.fineCellM).toBe(FINE_SECTOR_SIZE_M);

    for (const fine of grid.fine.values()) {
      const coarse = grid.coarse.get(fine.coarseKey);
      expect(coarse).toBeDefined();
      expect(coarse!.fineKeys).toContain(fine.key);
      expect(coarse!.fineKeys.length).toBeLessThanOrEqual(COARSE_SECTOR_FACTOR * COARSE_SECTOR_FACTOR);
    }
  });

  test('velocity + road-spline lookahead prefetches 250m+ ahead at 200+ mph', () => {
    const startNode = bake.roadGraph.nodes[Math.floor(bake.roadGraph.nodes.length / 2)];
    const pos = { x: startNode.x, y: 0, z: startNode.z };
    // 94 m/s (~210 mph) along +Z
    const vel = { x: 0, y: 0, z: 94 };
    const fwd = { x: 0, y: 0, z: 1 };

    const pred = computeStreamingLookahead(pos, vel, fwd, bake.roadGraph);
    expect(pred.lookaheadDistanceM).toBeGreaterThan(250);
    expect(pred.predictedPos.z - pos.z).toBeGreaterThan(250);
    expect(pred.lookaheadRoadNodes.length).toBeGreaterThan(1);
    expect(pred.priorityFineSectors.size).toBeGreaterThan(2);
    expect(pred.priorityCoarseSectors.size).toBeGreaterThan(0);
  });

  test('enforces strict eviction hysteresis (R_load < R_unload) without boundary thrashing', () => {
    const grid = HierarchicalSectorGrid.fromBake(bake);
    expect(() => new WorldStreamingStateMachine(grid, { fineLoadM: 400, fineUnloadM: 400 })).toThrow();

    const sm = new WorldStreamingStateMachine(grid);
    const targetFine = Array.from(grid.fine.values())[0]!;
    const entry = sm.entries.get(targetFine.key)!;

    // 1. Enter load radius -> transitions unloaded -> reading -> activate
    const nearPos = { x: targetFine.centerX + DEFAULT_STREAMING_RADII.fineLoadM - 20, y: 0, z: targetFine.centerZ };
    const zeroVel = { x: 0, y: 0, z: 0 };
    const fwd = { x: 0, y: 0, z: -1 };
    const s1 = sm.evaluate(nearPos, zeroVel, fwd, { nodes: [] });
    expect(s1.requestedReads).toContain(targetFine.key);
    expect(entry.stage).toBe('reading');

    sm.advanceStage(targetFine.key, 'ramReady');
    sm.advanceStage(targetFine.key, 'vramBudgeted');
    sm.advanceStage(targetFine.key, 'active');
    expect(entry.loadCount).toBe(1);

    // 2. Oscillate inside hysteresis band (between R_load and R_unload): MUST NOT evict or reload
    const bandDist = (DEFAULT_STREAMING_RADII.fineLoadM + DEFAULT_STREAMING_RADII.fineUnloadM) * 0.5;
    for (let i = 0; i < 6; i++) {
      const oscillated = {
        x: targetFine.centerX + (i % 2 === 0 ? bandDist : DEFAULT_STREAMING_RADII.fineLoadM + 10),
        y: 0,
        z: targetFine.centerZ,
      };
      const st = sm.evaluate(oscillated, zeroVel, fwd, { nodes: [] });
      expect(st.evictions).not.toContain(targetFine.key);
      expect(entry.stage).toBe('active');
    }
    expect(entry.loadCount).toBe(1);
    expect(entry.unloadCount).toBe(0);

    // 3. Cross well past unload radius -> flagged for eviction
    const farDist = Math.max(DEFAULT_STREAMING_RADII.fineUnloadM, DEFAULT_STREAMING_RADII.collisionUnloadM) + 60;
    const farPos = { x: targetFine.centerX + farDist, y: 0, z: targetFine.centerZ };
    const sFar = sm.evaluate(farPos, zeroVel, fwd, { nodes: [] });
    expect(sFar.evictions).toContain(targetFine.key);
  });

  test('validates 5-stage asset lifecycle and ahead-of-time collision path readiness', () => {
    const sim = createCitySim(bake);
    expect(sim.verifyPathCollisionReady({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 92 }, { x: 0, y: 0, z: 1 })).toBe(true);

    const grid = sim.getStreamingGrid();
    const sm = new WorldStreamingStateMachine(grid);
    const evalRes = sm.evaluate({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 92 }, { x: 0, y: 0, z: 1 }, bake.roadGraph);
    expect(evalRes.requestedReads.length).toBeGreaterThan(0);

    // Requested reads strictly place collision_road before hlod_terrain and building_prop
    for (let i = 1; i < evalRes.requestedReads.length; i++) {
      const prev = sm.entries.get(evalRes.requestedReads[i - 1])!;
      const curr = sm.entries.get(evalRes.requestedReads[i])!;
      expect(STREAMING_PRIORITY_ORDER[prev.priority]).toBeLessThanOrEqual(
        STREAMING_PRIORITY_ORDER[curr.priority],
      );
    }

    // Activate all lookahead collision sectors and verify path check passes
    for (const key of evalRes.lookahead.priorityFineSectors) {
      const e = sm.entries.get(key);
      if (e && e.stage === 'reading') {
        sm.advanceStage(key, 'ramReady');
        sm.advanceStage(key, 'vramBudgeted');
        sm.advanceStage(key, 'active');
      }
    }
    const ready = sm.isCollisionPathReady({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 92 }, { x: 0, y: 0, z: 1 }, bake.roadGraph);
    expect(ready.ready).toBe(true);
    expect(ready.pendingKeys).toHaveLength(0);
  });

  test('fixed ObjectPool & RingBuffer reuse slots with zero growth/overrun', () => {
    const pool = new ObjectPool(4, (i) => ({ id: i, value: 0 }), (s) => { s.value = 0; });
    const a = pool.acquire()!;
    expect(pool.acquire()).not.toBeNull();
    expect(pool.acquire()).not.toBeNull();
    expect(pool.acquire()).not.toBeNull();
    expect(pool.acquire()).toBeNull();
    expect(pool.inUseCount).toBe(4);
    expect(pool.peakInUse).toBe(4);

    a.item.value = 99;
    pool.release(a.index);
    expect(a.item.value).toBe(0);
    expect(pool.inUseCount).toBe(3);
    const reacquired = pool.acquire()!;
    expect(reacquired.index).toBe(a.index);

    const ring = new RingBuffer(3, () => ({ x: 0 }));
    for (let i = 1; i <= 5; i++) {
      ring.allocateSlot().x = i;
    }
    expect(ring.length).toBe(3);
    expect(ring.overwrites).toBe(2);
    expect(ring.getOldest(0)?.x).toBe(3);
    expect(ring.getNewest(0)?.x).toBe(5);

    const decals = createHeadlessDecalRing(8);
    for (let i = 0; i < 12; i++) decals.allocateSlot().x = i;
    expect(decals.length).toBe(8);
    expect(decals.overwrites).toBe(4);
  });
});

describe('Phase 3: Worker Decode, GPU Budgets, HLODs & Horizon Vistas', () => {
  const bake = bakeLevel(MIDTOWN_LEVEL, GAME_CONTENT);

  test('GpuUploadBudget prioritizes collision_road and enforces per-frame byte/op caps', () => {
    const budget = new GpuUploadBudget({
      maxUploadBytesPerFrame: 2048,
      maxUploadOpsPerFrame: 2,
      maxUnmapOpsPerFrame: 2,
    });
    const order: string[] = [];

    budget.enqueueUpload({ id: 'mip', priority: 'high_res_mip', byteSize: 512, execute: () => order.push('mip') });
    budget.enqueueUpload({ id: 'prop', priority: 'building_prop', byteSize: 512, execute: () => order.push('prop') });
    budget.enqueueUpload({ id: 'hlod', priority: 'hlod_terrain', byteSize: 1024, execute: () => order.push('hlod') });
    budget.enqueueUpload({ id: 'road', priority: 'collision_road', byteSize: 1024, execute: () => order.push('road') });

    budget.enqueueUnmap({ id: 'u1', execute: () => order.push('unmap1') });
    budget.enqueueUnmap({ id: 'u2', execute: () => order.push('unmap2') });
    budget.enqueueUnmap({ id: 'u3', execute: () => order.push('unmap3') });

    const f1 = budget.processFrame();
    expect(f1.uploadsExecuted).toBe(2);
    expect(f1.bytesUploaded).toBe(2048);
    expect(f1.unmapsExecuted).toBe(2);
    expect(order).toEqual(['road', 'hlod', 'unmap1', 'unmap2']);

    const f2 = budget.processFrame();
    expect(f2.uploadsExecuted).toBe(2);
    expect(f2.unmapsExecuted).toBe(1);
    expect(order).toEqual(['road', 'hlod', 'unmap1', 'unmap2', 'prop', 'mip', 'unmap3']);
  });

  test('GpuResourceTracker releases evicted sector VAOs and VBOs cleanly', () => {
    const deleted: string[] = [];
    const tracker = new GpuResourceTracker({
      deleteBuffer: () => deleted.push('buf'),
      deleteVertexArray: () => deleted.push('vao'),
      deleteTexture: () => deleted.push('tex'),
    });
    const vao = tracker.vao({} as WebGLVertexArrayObject);
    const buf = tracker.buffer({} as WebGLBuffer);
    expect(tracker.liveCount).toBe(2);
    tracker.releaseVao(vao);
    tracker.releaseBuffer(buf);
    expect(tracker.liveCount).toBe(0);
    expect(deleted).toEqual(['vao', 'buf']);
  });

  test('StreamingWorkerClient unpacks and decimates geometry asynchronously', async () => {
    const worker = new StreamingWorkerClient();
    const tallBuilding = buildPieceCpuMesh({
      builder: 'box',
      material: 'glass',
      tint: [1, 1, 1, 1],
      x: 0,
      y: 0,
      z: 0,
      size: [20, 48, 20],
      yawRad: 0,
      circuitOnly: false,
    }).mesh;

    const fullRes = await worker.decodeMeshAsync(tallBuilding, 1.0);
    expect(fullRes.mesh.indices.length).toBe(tallBuilding.indices.length);

    const hlodRes = await worker.decodeMeshAsync(tallBuilding, 0.25);
    expect(hlodRes.mesh.indices.length).toBeLessThan(tallBuilding.indices.length);
    expect(hlodRes.mesh.boundingRadius).toBeGreaterThan(0);
    worker.dispose();
  });

  test('HLOD cluster mesh dramatically cuts triangles and draw calls vs individual buildings', () => {
    const buildings = bake.pieces.filter((p) => !p.circuitOnly && p.builder === 'box').slice(0, 12);
    expect(buildings.length).toBeGreaterThan(4);

    let detailedTris = 0;
    for (const b of buildings) {
      detailedTris += buildPieceCpuMesh(b).mesh.indices.length / 3;
    }
    const hlod = buildHlodClusterMesh(buildings, 0, 0);
    expect(hlod).not.toBeNull();
    const hlodTris = hlod!.indices.length / 3;
    expect(hlodTris).toBeLessThan(detailedTris * 0.65);
  });

  test('a far cluster has no walls that stand where no building does', () => {
    const buildings = bake.pieces.filter((p) => !p.circuitOnly && p.builder === 'box' && p.size[1] >= 5).slice(0, 80);
    const { positions, indices } = buildHlodClusterMesh(buildings, 0, 0)!;
    let stray = 0;
    for (let t = 0; t < indices.length; t += 3) {
      const mid = [0, 1, 2].map((axis) => (positions[indices[t] * 3 + axis] + positions[indices[t + 1] * 3 + axis] + positions[indices[t + 2] * 3 + axis]) / 3);
      const onBuilding = buildings.some((p) => {
        const c = Math.cos(p.yawRad);
        const n = Math.sin(p.yawRad);
        const dx = mid[0] - p.x;
        const dz = mid[2] - p.z;
        return Math.abs(dx * c - dz * n) <= p.size[0] / 2 + 0.1 && Math.abs(dx * n + dz * c) <= p.size[2] / 2 + 0.1 && mid[1] <= p.y + p.size[1] + 0.1;
      });
      if (!onBuilding) stray++;
    }
    expect(stray).toBe(0);
  });

  test('Clipmap terrain tiers, horizon skyline ring, mip tiers, and Bayer dither crossfades work cleanly', () => {
    const clip = buildClipmapGroundMeshes(bake.halfExtent, 280);
    expect(clip.inner.indices.length).toBeGreaterThan(clip.mid.indices.length);
    expect(clip.mid.indices.length).toBeGreaterThan(clip.outer.indices.length);

    const horizon = buildHorizonSkylineMesh(bake.halfExtent, 280, 32);
    expect(horizon.indices.length).toBeGreaterThan(0);
    expect(horizon.boundingRadius).toBeGreaterThan(bake.halfExtent + 280);

    expect(desiredMipTierForDistance(50)).toBe(2);
    expect(desiredMipTierForDistance(300)).toBe(1);
    expect(desiredMipTierForDistance(600)).toBe(0);

    const midBand = (DEFAULT_LOD_CROSSFADE.farStartM + DEFAULT_LOD_CROSSFADE.farEndM) * 0.5;
    const dithered = evaluateLodCrossfade(midBand, true);
    expect(dithered.drawFine).toBe(true);
    expect(dithered.drawHlod).toBe(true);
    expect(dithered.fineFade).toBeCloseTo(0.5, 4);
    expect(dithered.hlodFade).toBeCloseTo(-0.5, 4);

    const crisp = evaluateLodCrossfade(midBand + 1, false);
    expect(crisp.drawFine).toBe(false);
    expect(crisp.drawHlod).toBe(true);
    expect(crisp.hlodFade).toBe(1);

    // Sanity check mesh helper import
    const unitBox = createBoxMesh(2, 2, 2);
    expect(unitBox.boundingRadius).toBeGreaterThan(1.5);
  });
});
