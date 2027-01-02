import { afterEach, describe, expect, test } from 'bun:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ContentFormat } from '@metro/content';
import { ECSWorld, WsClientMessage, WsServerMessage } from '@metro/shared';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PlayerVehicleComponent,
  RoamerBrainComponent,
  TrafficBrainComponent,
  TransformComponent,
} from '@metro/sim/ecs/components';
import { AgentImpactEvent } from '@metro/sim/ecs/events';
import { SpatialHashGrid } from '@metro/sim/engine/physics';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { Simulation } from '@metro/sim/sim/Simulation';
import {
  BUBBLE_HYSTERESIS_MIN_M,
  computeDynamicTrafficQuota,
  computeRaceRouteThinning,
  computeTrafficBubbleCenter,
  computeZoneDensityFactor,
  DEFAULT_BUBBLE_RING_CONFIG,
  effectiveBubbleConfig,
  isInCameraFrustum,
  isSpotVisibleToPlayer,
  pickTrafficPaintTint,
  VehiclePhysicsPool,
} from '@metro/sim/game/trafficBubble';
import { movingFullness } from '@metro/sim/game/streetFullness';
import { edgeSpeedLimit, IMPATIENT_LOOK_M, rightOfWaySpeedLimit, STOP_LINE_M } from '@metro/sim/game/trafficRules';
import { RealtimeHub, selectRelevantPeersFor } from '../apps/server/src/RealtimeHub';
import { RemoteVehicleComponent } from '../src/ecs/presentationComponents';
import { NetworkSyncSystem, spawnRemoteCar } from '../src/ecs/systems';
import { collectMinimapMarkers } from '../src/game/telemetry';
import { collectWorldSounds } from '../src/game/worldSounds';
import type { GPUMesh } from '../src/engine/renderer';

describe('Phase 5: Concentric Traffic Bubbles, AI Roamers & Multiplayer Ghosting', () => {
  test('bubble center leads along velocity while outer ring enforces >= 50m hysteresis', () => {
    const idleCenter = computeTrafficBubbleCenter(10, 20, 0, 0, { x: 0, z: 0 });
    expect(idleCenter).toEqual({ x: 10, z: 20 });

    const fastCenter = computeTrafficBubbleCenter(0, 0, 0, -45, { x: 0, z: 0 });
    expect(fastCenter.z).toBeLessThan(-60);

    const cfg = effectiveBubbleConfig(1000, {
      innerRadiusM: 180,
      outerSpawnRadiusM: 360,
      outerDespawnRadiusM: 372,
      velocityBiasMaxM: DEFAULT_BUBBLE_RING_CONFIG.velocityBiasMaxM,
    });
    expect(cfg.outerDespawnRadiusM - cfg.outerSpawnRadiusM).toBeGreaterThanOrEqual(BUBBLE_HYSTERESIS_MIN_M);
    expect(cfg.outerSpawnRadiusM - cfg.innerRadiusM).toBeGreaterThanOrEqual(50);
  });

  test('frustum + LOS occlusion checks avoid mid-screen pop-in', () => {
    const frustum = { camX: 0, camZ: 0, fwdX: 0, fwdZ: -1, cosHalfFov: Math.cos(Math.PI / 4), fogRangeM: 300 };
    expect(isInCameraFrustum(frustum, 0, -100)).toBe(true);
    expect(isInCameraFrustum(frustum, 0, 100)).toBe(false);

    const emptyGrid = new SpatialHashGrid(36);
    emptyGrid.build([]);
    // Clear line-of-sight inside fog range -> visible to player (unsafe to pop in).
    expect(isSpotVisibleToPlayer({ spatialGrid: emptyGrid }, frustum, 0, 0, 0, -120, [])).toBe(true);

    // Blocked by a building AABB between camera (0,0) and (0,-120) -> occluded (safe to spawn).
    const occludedGrid = new SpatialHashGrid(36);
    occludedGrid.build([{ kind: 'box' as const, min: { x: -12, y: 0, z: -70 }, max: { x: 12, y: 30, z: -50 } }]);
    expect(isSpotVisibleToPlayer({ spatialGrid: occludedGrid }, frustum, 0, 0, 0, -120, [])).toBe(false);

    // Beyond fog horizon -> not visible.
    expect(isSpotVisibleToPlayer({ spatialGrid: emptyGrid }, frustum, 0, 0, 0, -340, [])).toBe(false);
  });

  test('dynamic traffic quota scales by zone, time of day, FPS budget, and active race thinning', () => {
    const denseNodes = Array.from({ length: 18 }, (_, i) => ({
      x: ((i % 4) - 1.5) * 60,
      z: (Math.floor(i / 4) - 2) * 60,
      neighbors: [0, 1, 2, 3],
    }));
    const downtownFactor = computeZoneDensityFactor(denseNodes, 0, 0);
    const edgeFactor = computeZoneDensityFactor(denseNodes, 700, 700);
    expect(downtownFactor).toBeGreaterThan(edgeFactor);

    expect(movingFullness('noon', 'normal')).toBeGreaterThan(movingFullness('night', 'normal'));
    expect(computeRaceRouteThinning('checkpoint', [{ x: 0, z: 0 }], 0, 0)).toBeLessThan(0.6);
    expect(computeRaceRouteThinning('cruise', [{ x: 0, z: 0 }], 500, 500)).toBe(1);

    const quotaHigh = computeDynamicTrafficQuota({
      poolSize: 40,
      baseDensity: 1,
      zoneDensityFactor: downtownFactor,
      fullness: movingFullness('noon', 'normal'),
      frameBudgetScale: 1,
      raceThinningFactor: 1,
    });
    const quotaThinned = computeDynamicTrafficQuota({
      poolSize: 40,
      baseDensity: 1,
      zoneDensityFactor: edgeFactor,
      fullness: movingFullness('night', 'normal'),
      frameBudgetScale: 0.5,
      raceThinningFactor: 0.35,
    });
    expect(quotaHigh).toBeGreaterThan(quotaThinned);
    expect(quotaThinned).toBeGreaterThanOrEqual(1);
  });

  test('road-network spline edges encode lane offsets, speed limits, and right-of-way yields', () => {
    const level = GAME_CONTENT.get(ContentFormat.Level, 'midtown')!;
    const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const edges = sim.city.roadGraph.edges ?? [];
    expect(edges.length).toBeGreaterThan(0);

    const sampleEdge = edges[0];
    expect(typeof sampleEdge.lanesPerSide).toBe('number');
    expect(typeof sampleEdge.speedLimitMs).toBe('number');
    expect(edgeSpeedLimit(sampleEdge, 14)).toBeGreaterThan(0);

    const selfObs = { x: 0, z: 25, y: 0, headingRad: 0 };
    const targetNode = { id: 1, x: 0, z: 0, neighbors: [0, 2, 3] };
    const crossingCar = { x: 6, z: 0, y: 0, headingRad: Math.PI * 0.5 };
    const mergingCar = { x: 4, z: 0, y: 0, headingRad: 0 };

    const yieldSpeed = rightOfWaySpeedLimit(
      selfObs,
      targetNode,
      { yieldsToArterial: true },
      STOP_LINE_M + 4,
      [crossingCar],
      16,
    );
    const mergeSpeed = rightOfWaySpeedLimit(
      selfObs,
      targetNode,
      { isMerge: true },
      STOP_LINE_M + 6,
      [mergingCar],
      16,
    );
    expect(yieldSpeed).toBeLessThanOrEqual(16 * 0.55);
    expect(mergeSpeed).toBeLessThanOrEqual(16 * 0.55);
  });

  test('who has waited long enough lets only those go first who are near', () => {
    const me = { x: 0, z: STOP_LINE_M + 4, headingRad: 0, speedMs: 0 };
    const junction = { id: 1, x: 0, z: 0, neighbors: [0, 2, 3, 4], axisRad: 0 };
    const limit = (x: number, lookM?: number) => rightOfWaySpeedLimit(me, junction, { yieldsToArterial: true }, STOP_LINE_M + 4, [{ x, z: 0, headingRad: Math.PI / 2, speedMs: 12 }], 16, STOP_LINE_M, lookM);
    expect(limit(25)).toBeLessThan(16);
    expect(limit(25, IMPATIENT_LOOK_M)).toBe(16);
    expect(limit(10, IMPATIENT_LOOK_M)).toBeLessThan(16);
  });

  test('civilian traffic starts kinematic, promotes to pooled RaycastVehicle on impact, and recycles cleanly in outer ring', () => {
    const level = GAME_CONTENT.get(ContentFormat.Level, 'midtown')!;
    const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });

    const trafficIds = sim.ecs.query(TrafficBrainComponent, KinematicBodyComponent);
    expect(trafficIds.length).toBeGreaterThan(0);

    // All civilian traffic starts lightweight kinematic (no pre-allocated 4-wheel RaycastVehicle).
    for (const eid of trafficIds) {
      const kin = sim.ecs.requireComponent(eid, KinematicBodyComponent);
      expect(kin.vehicle).toBeNull();
    }

    const pool = new VehiclePhysicsPool(4);
    expect(pool.availableCount).toBe(4);
    const targetEid = trafficIds[0];
    const targetKin = sim.ecs.requireComponent(targetEid, KinematicBodyComponent);
    const targetBrain = sim.ecs.requireComponent(targetEid, TrafficBrainComponent);
    sim.ecs.requireComponent(targetEid, ActiveComponent).active = true;
    targetKin.body.position.x = sim.vehicle.position.x + 18;
    targetKin.body.position.z = sim.vehicle.position.z + 18;

    // Emit collision impact from player to traffic car -> promotes to full pooled RaycastVehicle.
    sim.ecs.events.send(AgentImpactEvent, new AgentImpactEvent(targetEid, 12));
    sim.step(1 / 60);

    expect(targetKin.vehicle).not.toBeNull();
    expect(targetKin.pooledPhysics).toBe(true);
    expect(targetBrain.physicsCooldownSec).toBeGreaterThan(0);

    // Drain event buffer one tick, then fast-forward physicsCooldownSec -> cleanly demotes the rig back to the pool.
    sim.step(1 / 60);
    targetBrain.physicsCooldownSec = 0.02;
    targetKin.body.stunTimer = 0;
    targetKin.body.velocity.x = 0;
    targetKin.body.velocity.z = 0;
    if (targetKin.vehicle) {
      targetKin.vehicle.velocity.x = 0;
      targetKin.vehicle.velocity.z = 0;
    }
    for (let s = 0; s < 3; s++) sim.step(1 / 60);
    expect(targetKin.vehicle).toBeNull();
    expect(targetKin.pooledPhysics).toBe(false);

    // Enabling camera frustum bubble recycles cars left far behind back into the outer spawn ring.
    sim.setBubbleView(
      { camX: sim.vehicle.position.x, camZ: sim.vehicle.position.z, fwdX: 0, fwdZ: -1, cosHalfFov: 0.7, fogRangeM: 320 },
      'noon',
      1.0,
    );
    targetKin.body.position.x = sim.vehicle.position.x;
    targetKin.body.position.z = sim.vehicle.position.z + 700; // 700 m behind camera
    sim.step(1 / 60);
    const recycledDist = Math.hypot(
      targetKin.body.position.x - sim.vehicle.position.x,
      targetKin.body.position.z - sim.vehicle.position.z,
    );
    expect(recycledDist).toBeLessThan(550);

    // Shared tint palette produces deterministic vibrant finishes.
    const c1 = pickTrafficPaintTint(0);
    const c2 = pickTrafficPaintTint(1);
    expect(c1).not.toEqual(c2);
  });

  test('AI Roamer Director manages 4-12 roamers in Cruise, LOD physics promotion, asset budget, and Head-to-Head challenge', () => {
    const level = GAME_CONTENT.get(ContentFormat.Level, 'midtown')!;
    const prefetched: string[] = [];
    const sim = new Simulation({
      level,
      catalog: GAME_CONTENT,
      vehicleId: 'kestrel_gt',
      onPrefetchVehicle: (spec) => prefetched.push(spec.id),
    });
    // The city opens in free roam.
    expect(sim.missions.eventRunning).toBe(false);

    sim.roamers.desiredCount = 6;
    sim.roamers.assetBudget = 5;

    for (let i = 0; i < 6; i++) sim.step(1 / 60);

    const summary = sim.getRoamerSummary();
    expect(summary.activeCount).toBe(6);
    expect(summary.assetBudgetUsed).toBeLessThanOrEqual(5);
    expect(prefetched.length).toBeGreaterThan(0);

    const activeRoamerIds = sim.ecs
      .query(RoamerBrainComponent, KinematicBodyComponent, ActiveComponent)
      .filter((eid) => sim.ecs.requireComponent(eid, ActiveComponent).active);
    expect(activeRoamerIds.length).toBe(6);

    // Move first active roamer next to player -> promotes to full RaycastVehicle and surfaces Cruise challenge candidate.
    const firstKin = sim.ecs.requireComponent(activeRoamerIds[0], KinematicBodyComponent);
    firstKin.body.position.x = sim.vehicle.position.x + 12;
    firstKin.body.position.z = sim.vehicle.position.z;
    sim.step(1 / 60);

    const candidate = sim.getRoamerChallengeCandidate();
    expect(candidate).not.toBeNull();
    expect(firstKin.vehicle).not.toBeNull();

    expect(sim.triggerNearestRoamerChallenge()).toBe(true);
    const activeChallenge = sim.getRoamerChallenge();
    expect(activeChallenge?.status).toBe('active');
    expect(activeChallenge?.distanceRemainingM).toBeGreaterThan(200);
  });

  test('server spatial relevancy caps broadcasts to nearest bubble peers and pins active racers', () => {
    const candidates = Array.from({ length: 16 }, (_, i) => ({
      peerId: `peer_${i}`,
      x: i * 40,
      z: 0,
      vx: 0,
      vz: 0,
      pinned: false,
    }));
    const relevant = selectRelevantPeersFor(
      { x: 0, z: 0, vx: 0, vz: 0 },
      candidates,
      new Set(),
      { radiusM: 500, hysteresisM: 50, limit: 10 },
    );
    expect(relevant.size).toBe(10);
    expect(relevant.has('peer_0')).toBe(true);
    expect(relevant.has('peer_9')).toBe(true);
    expect(relevant.has('peer_15')).toBe(false);

    // Out-of-range pinned peer stays relevant even beyond radiusM.
    candidates[15].pinned = true;
    const pinnedSet = selectRelevantPeersFor(
      { x: 0, z: 0, vx: 0, vz: 0 },
      candidates,
      relevant,
      { radiusM: 500, hysteresisM: 50, limit: 10 },
    );
    expect(pinnedSet.has('peer_15')).toBe(true);
  });

  test('non-solid ghosted remote cars pass through without collision impulse while solid peers collide', () => {
    const ecs = new ECSWorld();
    const fakeMesh = {} as GPUMesh;
    const fakeTex = {} as WebGLTexture;

    const playerEid = ecs.createEntity();
    const sim = new Simulation({
      level: GAME_CONTENT.get(ContentFormat.Level, 'midtown-classic')!,
      catalog: GAME_CONTENT,
      vehicleId: 'kestrel_gt',
    });
    const playerCar = sim.vehicle;
    playerCar.position.x = 0;
    playerCar.position.y = 0.85;
    playerCar.position.z = 0;
    playerCar.velocity.x = 25;
    ecs.addComponent(playerEid, PlayerVehicleComponent, new PlayerVehicleComponent(playerCar));

    const remoteEid = spawnRemoteCar(
      ecs,
      { body: fakeMesh, wheel: fakeMesh, texture: fakeTex },
      { peerId: 'p2', name: 'GhostPeer', color: [1, 0, 0], tint: [1, 0, 0, 0.38] },
    );
    const remoteComp = ecs.requireComponent(remoteEid, RemoteVehicleComponent);
    const remoteTf = ecs.requireComponent(remoteEid, TransformComponent);
    remoteTf.position.x = 1.0;
    remoteTf.position.y = 0.85;
    remoteTf.position.z = 0;
    remoteComp.remoteGhosted = true;
    remoteComp.ghostAlpha = 0.38;

    const fakeRealtime = {
      onPeerJoined: null,
      onPeerLeft: null,
      onPeerSnapshot: null,
      getStatus: () => ({ callsign: 'Local' }),
      broadcastTelemetry: () => {},
    } as unknown as ConstructorParameters<typeof NetworkSyncSystem>[0];
    const netSys = new NetworkSyncSystem(fakeRealtime, fakeMesh, fakeMesh, fakeTex);
    netSys.onAttach(ecs);

    // Ghosted remote peer causes zero collision impulse.
    netSys.update(ecs, { dt: 1 / 60, elapsedTime: 1, alpha: 1 });
    expect(playerCar.velocity.x).toBe(25);

    // Solid peer (non-ghosted & full alpha) applies separation + momentum bounce.
    remoteComp.remoteGhosted = false;
    remoteComp.phaseAgeSec = 2.0;
    remoteComp.ghostAlpha = 0.99;
    remoteComp.buffer.push({
      t: performance.now() / 1000 - 0.1,
      position: { x: 1.0, y: 0.85, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      velocity: { x: 0, y: 0, z: 0 },
    });
    netSys.update(ecs, { dt: 1 / 60, elapsedTime: 1.02, alpha: 1 });
    expect(playerCar.velocity.x).toBeLessThan(25);
  });
});

describe('RealtimeHub integration: spatial relevancy & ghosted packets', () => {
  let server: http.Server | null = null;
  let hub: RealtimeHub | null = null;
  const sockets: WebSocket[] = [];

  afterEach(async () => {
    for (const s of sockets.splice(0)) s.close();
    hub?.dispose();
    hub = null;
    if (server) await new Promise<void>((res) => server!.close(() => res()));
    server = null;
  });

  test('hub limits ws:state broadcasts to nearest relevancyLimit peers inside radius and relays ghosted flags', async () => {
    server = http.createServer();
    hub = new RealtimeHub(server, {
      raceTickMs: 50,
      limits: {
        maxConnectionsPerIp: 24,
        maxPeersPerRoom: 20,
        relevancyRadiusM: 250,
        relevancyHysteresisM: 50,
        relevancyLimit: 8,
      },
    });
    await new Promise<void>((res) => server!.listen(0, '127.0.0.1', res));
    const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;

    interface Client {
      ws: WebSocket;
      msgs: WsServerMessage[];
      send: (m: WsClientMessage) => void;
    }
    const clients: Client[] = [];
    for (let i = 0; i < 12; i++) {
      const ws = new WebSocket(url);
      sockets.push(ws);
      const msgs: WsServerMessage[] = [];
      ws.onmessage = (ev) => msgs.push(JSON.parse(String(ev.data)) as WsServerMessage);
      await new Promise<void>((res) => {
        ws.onopen = () => res();
      });
      const c: Client = { ws, msgs, send: (m) => ws.send(JSON.stringify(m)) };
      c.send({ type: 'room:join', roomId: 'bubble-test', name: `Driver${i}`, color: [0.5, 0.5, 0.5], levelId: 'midtown' });
      clients.push(c);
    }

    const t0 = Date.now();
    while (clients.some((c) => !c.msgs.some((m) => m.type === 'room:welcome'))) {
      if (Date.now() - t0 > 3000) throw new Error('timed out waiting for welcomes');
      await new Promise((r) => setTimeout(r, 10));
    }

    // Place client 0 at origin; place clients 1..9 near (30..210m) and clients 10..11 far away (900m+).
    for (let i = 0; i < 12; i++) {
      const x = i === 0 ? 0 : i < 10 ? i * 25 : 900 + i * 50;
      clients[i].send({
        type: 'ws:state',
        roomId: 'bubble-test',
        snapshot: {
          name: `Driver${i}`,
          color: [0.5, 0.5, 0.5],
          position: { x, y: 0.8, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
          velocity: { x: 0, y: 0, z: 0 },
          steerRad: 0.12,
          ghosted: i === 1,
          ...(i === 1 ? { ghostReason: 'menu' as const } : {}),
          speedKmh: 0,
          isDrifting: false,
          propsSmashed: 0,
          seq: 1,
          timestamp: Date.now(),
        },
      });
    }

    await new Promise((r) => setTimeout(r, 80));
    clients[0].msgs.length = 0;

    // Re-send from near client 1 (ghosted in menu) and far client 11 (outside 250m bubble).
    clients[1].send({
      type: 'ws:state',
      roomId: 'bubble-test',
      snapshot: {
        name: 'Driver1',
        color: [0.5, 0.5, 0.5],
        position: { x: 25, y: 0.8, z: 0 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
        velocity: { x: 0, y: 0, z: 0 },
        steerRad: 0.25,
        ghosted: true,
        ghostReason: 'menu',
        speedKmh: 0,
        isDrifting: false,
        propsSmashed: 0,
        seq: 2,
        timestamp: Date.now(),
      },
    });
    clients[11].send({
      type: 'ws:state',
      roomId: 'bubble-test',
      snapshot: {
        name: 'Driver11',
        color: [0.5, 0.5, 0.5],
        position: { x: 1450, y: 0.8, z: 0 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
        velocity: { x: 0, y: 0, z: 0 },
        speedKmh: 0,
        isDrifting: false,
        propsSmashed: 0,
        seq: 2,
        timestamp: Date.now(),
      },
    });

    await new Promise((r) => setTimeout(r, 60));
    const gotFrom1 = clients[0].msgs.find((m) => m.type === 'ws:state' && m.snapshot.name === 'Driver1');
    const gotFrom11 = clients[0].msgs.find((m) => m.type === 'ws:state' && m.snapshot.name === 'Driver11');

    expect(gotFrom1).toBeDefined();
    if (gotFrom1?.type === 'ws:state') {
      expect(gotFrom1.snapshot.ghosted).toBe(true);
      expect(gotFrom1.snapshot.ghostReason).toBe('menu');
      expect(gotFrom1.snapshot.steerRad).toBeCloseTo(0.25, 2);
    }
    expect(gotFrom11).toBeUndefined();
  });

  test('unseen joined peer stays hidden/silent/non-solid until first snapshot, then snaps cleanly to real pose', () => {
    const ecs = new ECSWorld();
    const fakeMesh = {} as GPUMesh;
    const fakeTex = {} as WebGLTexture;

    const fakeRealtime = {
      onPeerJoined: null as ((p: { peerId: string; name: string; color: [number, number, number]; joinedAt: number }) => void) | null,
      onPeerLeft: null,
      onPeerSnapshot: null as ((s: unknown) => void) | null,
      getStatus: () => ({ callsign: 'Local' }),
      broadcastTelemetry: () => {},
    } as unknown as ConstructorParameters<typeof NetworkSyncSystem>[0];
    const netSys = new NetworkSyncSystem(fakeRealtime, fakeMesh, fakeMesh, fakeTex);
    netSys.onAttach(ecs);

    fakeRealtime.onPeerJoined?.({
      peerId: 'unseen_1',
      name: 'OutOfBubble',
      color: [0.2, 0.7, 1],
      joinedAt: Date.now(),
    });

    const remotes = ecs.query(RemoteVehicleComponent, TransformComponent);
    expect(remotes).toHaveLength(1);
    const remote = ecs.requireComponent(remotes[0], RemoteVehicleComponent);
    const tf = ecs.requireComponent(remotes[0], TransformComponent);
    expect(remote.outOfBubble).toBe(true);
    expect(remote.ghostAlpha).toBe(0);

    netSys.update(ecs, { dt: 1 / 60, elapsedTime: 1, alpha: 1 });
    expect(remote.outOfBubble).toBe(true);
    expect(remote.ghostAlpha).toBe(0);
    expect(collectMinimapMarkers(ecs, { x: 0, z: 0 }).remotePeers).toHaveLength(0);
    expect(collectWorldSounds(ecs, -30, 0.85, 68, 1)).toHaveLength(0);

    // First real snapshot arrives at (140, 0.85, -60): snaps transform immediately instead of lerping from (-30, 0.85, 68).
    fakeRealtime.onPeerSnapshot?.({
      peerId: 'unseen_1',
      name: 'OutOfBubble',
      color: [0.2, 0.7, 1],
      position: { x: 140, y: 0.85, z: -60 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      velocity: { x: 0, y: 0, z: 0 },
      headlights: true,
      speedKmh: 72,
      isDrifting: false,
      propsSmashed: 0,
      seq: 1,
      timestamp: Date.now(),
      transport: 'websocket',
    });

    expect(remote.outOfBubble).toBe(false);
    expect(remote.headlightsKnown).toBe(true);
    expect(remote.headlightsOn).toBe(true);
    expect(tf.position.x).toBe(140);
    expect(tf.position.z).toBe(-60);
    expect(tf.prevPosition.x).toBe(140);
    expect(tf.prevPosition.z).toBe(-60);

    netSys.update(ecs, { dt: 1 / 60, elapsedTime: 1.02, alpha: 1 });
    expect(remote.ghostAlpha).toBeGreaterThan(0.03);
    expect(collectMinimapMarkers(ecs, { x: 0, z: 0 }).remotePeers).toHaveLength(1);
    expect(collectWorldSounds(ecs, 140, 0.85, -60, 1.02)).toHaveLength(1);
  });
});
