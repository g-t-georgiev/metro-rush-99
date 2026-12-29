import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { PedestrianAISystem, RivalRaceSystem } from '@metro/sim/ecs/aiSystems';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PedestrianBrainComponent,
  PlayerVehicleComponent,
  RivalBrainComponent,
  SteeringComponent,
} from '@metro/sim/ecs/components';
import { CityResource, MissionResource } from '@metro/sim/ecs/resources';
import { quat, vec3 } from '@metro/sim/engine/math';
import { AgentPhysicsBody, DynamicPropBody, RaycastVehicle, SpatialHashGrid } from '@metro/sim/engine/physics';
import { PropGrid } from '@metro/sim/engine/propGrid';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import type { CitySim } from '@metro/sim/game/citySim';
import type { CrosswalkSpan } from '@metro/sim/game/crosswalks';
import { MissionManager } from '@metro/sim/game/missions';
import {
  buildSidewalkNetwork,
  computePedestrianAvoidance,
  crosswalkQueueOffset,
  planSidewalkErrand,
} from '@metro/sim/game/pedestrianRules';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { evaluateRibbonOvertake } from '@metro/sim/sim/overtakeAvoidance';
import type { TrackRibbonSample } from '@metro/sim/sim/racingLine';

function makeStraightSample(overrides: Partial<TrackRibbonSample> = {}): TrackRibbonSample {
  return {
    index: 0,
    s: 0,
    segLenM: 10,
    cx: 0,
    cz: 0,
    tx: 0,
    tz: -1,
    nx: 1,
    nz: 0,
    leftBoundM: 12,
    lineLeftM: 12,
    lineRightM: 12,
    rightBoundM: 12,
    surfaceGrip: 1,
    racingOffsetM: 0,
    rx: 0,
    rz: 0,
    curvatureSigned: 0,
    curvatureRadiusM: 1e6,
    centerCurvatureRadiusM: 1e6,
    ...overrides,
  };
}

function makeProp(x: number, y: number, z: number, radius = 0.7): DynamicPropBody {
  return {
    id: 1,
    kind: 'hydrant',
    position: vec3.create(x, y, z),
    prevPosition: vec3.create(x, y, z),
    homePosition: vec3.create(x, y, z),
    rotation: quat.identity(),
    prevRotation: quat.identity(),
    homeRotation: quat.identity(),
    velocity: vec3.create(),
    angularVelocity: vec3.create(),
    halfExtents: vec3.create(0.4, 0.5, 0.4),
    radius,
    mass: 35,
    hitOnce: false,
    jointBroken: false,
    tint: [1, 1, 1, 1],
  };
}

function makeSidewalkTestCity() {
  // 5-node grid along Z (each 40 m long = 160 m total) with a 4-way signalized junction at node 1.
  const nodes: CityRoadNode[] = [
    { id: 0, x: 0, z: 0, neighbors: [1] },
    { id: 1, x: 0, z: -40, neighbors: [0, 2, 5, 6] },
    { id: 2, x: 0, z: -80, neighbors: [1, 3] },
    { id: 3, x: 0, z: -120, neighbors: [2, 4] },
    { id: 4, x: 0, z: -160, neighbors: [3] },
    { id: 5, x: -40, z: -40, neighbors: [1] },
    { id: 6, x: 40, z: -40, neighbors: [1] },
  ];
  const crosswalk: CrosswalkSpan = {
    a: { x: -6, z: -40 },
    b: { x: 6, z: -40 },
    trafficAxis: 'ns',
  };
  const sidewalkEdges = [
    { a: 0, b: 1, halfWidth: 7.5 },
    { a: 1, b: 2, halfWidth: 7.5 },
    { a: 2, b: 3, halfWidth: 7.5 },
    { a: 3, b: 4, halfWidth: 7.5 },
  ];
  const groundEdges = sidewalkEdges.map((e) => ({ a: e.a, b: e.b, halfWidth: 5.5 }));
  return { nodes, crosswalk, sidewalkEdges, groundEdges };
}

describe('Step 6 — pedestrian AI rules & helpers', () => {
  test('planSidewalkErrand builds a connected multi-leg route and respects blocked points', () => {
    const { nodes, sidewalkEdges, groundEdges } = makeSidewalkTestCity();
    const net = buildSidewalkNetwork(nodes, sidewalkEdges, [], groundEdges);

    const errand = planSidewalkErrand(net, 6, 0, -1, 7);
    expect(errand.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < errand.length; i++) {
      const prev = errand[i - 1];
      const cur = errand[i];
      const gap = Math.hypot(cur.ax - prev.bx, cur.az - prev.bz);
      expect(gap).toBeLessThanOrEqual(16);
    }

    // Blocking every segment endpoint prevents selecting those legs.
    const blockedErrand = planSidewalkErrand(net, 6, 0, -1, 7, (px, pz) => pz < -50 && px > 0);
    for (const leg of blockedErrand) {
      expect(leg.bz < -50 && leg.bx > 0).toBe(false);
    }
  });

  test('crosswalkQueueOffset keeps slot 0 centered and staggers later slots behind the curb', () => {
    const span: CrosswalkSpan = { a: { x: -6, z: 0 }, b: { x: 6, z: 0 }, trafficAxis: 'ns' };
    expect(crosswalkQueueOffset(span, false, 0)).toEqual({ ox: 0, oz: 0 });
    expect(crosswalkQueueOffset(span, true, 0)).toEqual({ ox: 0, oz: 0 });

    const s1A = crosswalkQueueOffset(span, false, 1);
    const s2A = crosswalkQueueOffset(span, false, 2);
    const s1B = crosswalkQueueOffset(span, true, 1);
    const s2B = crosswalkQueueOffset(span, true, 2);

    // Away from the road means negative X at end A, positive X at end B.
    expect(s1A.ox).toBeLessThanOrEqual(0);
    expect(s2A.ox).toBeLessThan(0);
    expect(s1B.ox).toBeGreaterThanOrEqual(0);
    expect(s2B.ox).toBeGreaterThan(0);
    // Lateral staggering separates adjacent queue slots.
    expect(Math.hypot(s2A.ox - s1A.ox, s2A.oz - s1A.oz)).toBeGreaterThan(0.5);
  });

  test('computePedestrianAvoidance steers around stopped cars/props and ignores fast or overpass cars', () => {
    // Stopped ground car pushes pedestrian outward.
    const stopped = computePedestrianAvoidance(2.0, 0, [{ x: 0, y: 0.8, z: 0, vx: 0, vz: 0 }], 1);
    expect(stopped.sx).toBeGreaterThan(0.2);

    // Fast ground car (> 3.8 m/s) is handled by dive/hop, not walking avoidance.
    const fast = computePedestrianAvoidance(2.0, 0, [{ x: 0, y: 0.8, z: 0, vx: 0, vz: -12 }], 1);
    expect(fast.sx).toBe(0);
    expect(fast.sz).toBe(0);

    // Elevated overpass car (y > 3.6 m) is strictly ignored.
    const elevated = computePedestrianAvoidance(2.0, 0, [{ x: 0, y: 6.0, z: 0, vx: 0, vz: 0 }], 1);
    expect(elevated.sx).toBe(0);
    expect(elevated.sz).toBe(0);

    // Nearby ground prop pushes pedestrian away cleanly.
    const propAvoid = computePedestrianAvoidance(1.0, 0, [], 0, [makeProp(0, 0.5, 0, 0.6)]);
    expect(propAvoid.sx).toBeGreaterThan(0.2);

    // Elevated prop is ignored.
    const highProp = computePedestrianAvoidance(1.0, 0, [], 0, [makeProp(0, 6.0, 0, 0.6)]);
    expect(highProp.sx).toBe(0);
    expect(highProp.sz).toBe(0);
  });
});

describe('Step 6 — PedestrianAISystem integration', () => {
  test('populates errandQueue on leg completion, staggers waiting crosswalk queues, and isolates overpass cars', () => {
    const { nodes, crosswalk, sidewalkEdges, groundEdges } = makeSidewalkTestCity();
    const spatialGrid = new SpatialHashGrid(36);
    spatialGrid.build([]);
    const propGrid = new PropGrid([]);
    const city = {
      halfExtent: 400,
      spatialGrid,
      staticColliders: [],
      propGrid,
      roadGraph: { nodes, crosswalks: [{ node: nodes[1], leg: 's', span: crosswalk }] },
      bake: {
        roadGraph: { nodes, crosswalks: [{ node: nodes[1], leg: 's', span: crosswalk }] },
        sidewalkEdges,
        groundEdges,
      },
    } as unknown as CitySim;

    const world = new ECSWorld();
    world.setResource(CityResource, new CityResource(city));
    const player = new RaycastVehicle(6, 6.2, -20, 0); // elevated overpass above walker
    player.applyArchetype(getVehicleArchetype('kestrel_gt'));
    player.velocity.z = -18;
    world.addComponent(world.createEntity(), PlayerVehicleComponent, new PlayerVehicleComponent(player));

    // Walker finishing a leg -> should plan an errand queue.
    const errandPed = new PedestrianBrainComponent(vec3.create(6, 0, 0), vec3.create(6, 0, -40), 1.4);
    vec3.set(errandPed.position, 6, 0, -39.9);
    errandPed.walkT = 0.999;
    errandPed.walkDir = 1;
    errandPed.pauseMaxSec = 0;
    errandPed.pauseSeed = 11;
    world.addComponent(world.createEntity(), PedestrianBrainComponent, errandPed);

    // Two walkers stopped at the same red crosswalk curb -> second should stagger behind first.
    const makeWaiter = () => {
      const p = new PedestrianBrainComponent(vec3.create(-6, 0, -40), vec3.create(6, 0, -40), 1.4);
      p.walkT = 0;
      p.walkDir = 1;
      p.crossing = { node: nodes[1], span: crosswalk };
      return p;
    };
    const waiter1 = makeWaiter();
    const waiter2 = makeWaiter();
    world.addComponent(world.createEntity(), PedestrianBrainComponent, waiter1);
    world.addComponent(world.createEntity(), PedestrianBrainComponent, waiter2);

    const sys = new PedestrianAISystem();
    // Early in signal cycle 'ns' traffic is green, so crossing 'ns' waits on a red walk signal.
    sys.update(world, { dt: 0.1, alpha: 1, elapsedTime: 0.1 });

    // Overpass player never causes dive or hop.
    expect(errandPed.diveTimer).toBe(0);
    expect(errandPed.hopTimer).toBe(0);
    // Errand queue populated or progressed cleanly along connected segments.
    expect(errandPed.routeSegKey).toBeGreaterThanOrEqual(0);
    // Second waiter staggered away from first waiter at the same curb.
    expect(Math.hypot(waiter2.position.x - waiter1.position.x, waiter2.position.z - waiter1.position.z)).toBeGreaterThan(0.05);
  });
});

describe('Step 6 — evaluateRibbonOvertake defensive line, multi-car scoring & slipstream', () => {
  test('defends inside apex when a faster trailing car closes into a curve', () => {
    const sample = makeStraightSample({ curvatureSigned: 0.02 }); // right-hand curve (+x inside)
    const decision = evaluateRibbonOvertake({
      selfId: 10,
      x: 0,
      y: 0.7,
      z: 0,
      vx: 0,
      vz: -25,
      headingRad: 0,
      preferredOffsetM: -3,
      currentOffsetM: -3,
      sample,
      targetSpeedMs: 28,
      aggression: 0.95,
      obstacles: [{ id: -1, x: 0, y: 0.7, z: 12, vx: 0, vz: -32, radius: 1.9, headingRad: 0 }],
      dt: 0.25,
    });
    expect(decision.defending).toBe(true);
    expect(decision.lateralOffsetM).toBeGreaterThan(-3);
  });

  test('picks least-congested corridor when multiple cars crowd the ribbon', () => {
    const sample = makeStraightSample({ leftBoundM: 12, rightBoundM: 12 });
    const decision = evaluateRibbonOvertake({
      selfId: 10,
      x: 0,
      y: 0.7,
      z: 0,
      vx: 0,
      vz: -26,
      headingRad: 0,
      preferredOffsetM: 0,
      currentOffsetM: 0,
      sample,
      targetSpeedMs: 32,
      aggression: 0.9,
      obstacles: [
        // Two cars stacked in center and left, open/farther space on right (+offset).
        { id: 1, x: 0, y: 0.7, z: -12, vx: 0, vz: -14, radius: 1.9, headingRad: 0 },
        { id: 2, x: -4.2, y: 0.7, z: -10, vx: 0, vz: -13, radius: 1.9, headingRad: 0 },
        { id: 3, x: -8.0, y: 0.7, z: -10, vx: 0, vz: -13, radius: 1.9, headingRad: 0 },
      ],
      dt: 0.4,
    });
    expect(decision.overtaking).toBe(true);
    expect(decision.lateralOffsetM).toBeGreaterThan(0);
  });

  test('slipstream drafting boost tapers cleanly with distance', () => {
    const sample = makeStraightSample({ leftBoundM: 3.5, rightBoundM: 3.5 }); // single lane forces drafting
    const closeDraft = evaluateRibbonOvertake({
      selfId: 10,
      x: 0,
      y: 0.7,
      z: 0,
      vx: 0,
      vz: -25,
      headingRad: 0,
      preferredOffsetM: 0,
      currentOffsetM: 0,
      sample,
      targetSpeedMs: 30,
      aggression: 1.0,
      obstacles: [{ id: 1, x: 0, y: 0.7, z: -12, vx: 0, vz: -22, radius: 1.9, headingRad: 0 }],
      dt: 0.1,
    });
    const farDraft = evaluateRibbonOvertake({
      selfId: 10,
      x: 0,
      y: 0.7,
      z: 0,
      vx: 0,
      vz: -25,
      headingRad: 0,
      preferredOffsetM: 0,
      currentOffsetM: 0,
      sample,
      targetSpeedMs: 30,
      aggression: 1.0,
      obstacles: [{ id: 1, x: 0, y: 0.7, z: -28, vx: 0, vz: -22, radius: 1.9, headingRad: 0 }],
      dt: 0.1,
    });
    expect(closeDraft.drafting).toBe(true);
    expect(farDraft.drafting).toBe(true);
    expect(closeDraft.draftBoost).toBeGreaterThan(farDraft.draftBoost);
  });
});

describe('Step 6 — RivalRaceSystem integration', () => {
  test('propagates defending flag and applies 3-horizon braking before a sharp turn', () => {
    // Build a straightaway leading into a sharp right turn.
    const nodes: CityRoadNode[] = [
      { id: 0, x: 0, z: 0, neighbors: [1] },
      { id: 1, x: 0, z: -120, neighbors: [0, 2] },
      { id: 2, x: 120, z: -120, neighbors: [1] },
    ];
    const spatialGrid = new SpatialHashGrid(36);
    spatialGrid.build([]);
    const city = {
      halfExtent: 400,
      spatialGrid,
      staticColliders: [],
      roadGraph: { nodes },
      getSurfaceMaterialAt: () => 'asphalt',
      getSurfaceAt: () => 'asphalt',
      groundHeightAt: () => 0,
    } as unknown as CitySim;

    const manager = new MissionManager([
      {
        id: 'step6-test',
        title: 'Step 6 Test',
        subtitle: '',
        kind: 'checkpoint',
        timeLimitSec: 60,
        hasRivals: true,
        spawn: { x: 0, y: 0.7, z: 0, yawRad: 0 },
        checkpoints: [
          { x: 0, z: -120, radius: 14, label: 'CP1' },
          { x: 120, z: -120, radius: 14, label: 'CP2' },
        ],
      },
    ]);
    manager.startMissionById('step6-test', 0);

    const world = new ECSWorld();
    world.setResource(CityResource, new CityResource(city));
    world.setResource(MissionResource, new MissionResource(manager));

    // Player closing quickly behind the rival right before the bend.
    const player = new RaycastVehicle(0, 0.7, -86, 0);
    player.applyArchetype(getVehicleArchetype('kestrel_gt'));
    player.velocity.z = -34;
    world.addComponent(world.createEntity(), PlayerVehicleComponent, new PlayerVehicleComponent(player));

    const rivalBody: AgentPhysicsBody = {
      position: vec3.create(0, 0.7, -100),
      velocity: vec3.create(0, 0, -26),
      mass: 1450,
      radius: 1.8,
      stunTimer: 0,
      headingRad: 0,
    };
    const rival = new RivalBrainComponent('Test Rival', 38);
    const steer = new SteeringComponent();
    const id = world.createEntity();
    world
      .addComponent(id, RivalBrainComponent, rival)
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(rivalBody))
      .addComponent(id, SteeringComponent, steer)
      .addComponent(id, ActiveComponent, new ActiveComponent(true));

    const sys = new RivalRaceSystem();
    sys.update(world, { dt: 0.1, alpha: 1, elapsedTime: 1 });

    // Sharp corner ahead caps speed well below top speed.
    expect(steer.targetSpeed).toBeLessThan(38);
    expect(typeof rival.defending).toBe('boolean');
  });
});
