import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { AgentLocomotionSystem, AgentStaticCollisionSystem } from '@metro/sim/ecs/agentSystems';
import {
  ActiveComponent,
  KinematicBodyComponent,
  RivalBrainComponent,
  SteeringComponent,
} from '@metro/sim/ecs/components';
import { CityResource } from '@metro/sim/ecs/resources';
import { vec3 } from '@metro/sim/engine/math';
import {
  AgentPhysicsBody,
  RaycastVehicle,
  restRideHeight,
  SpatialHashGrid,
  StaticBoxCollider,
  vehicleConfigFromSpec,
} from '@metro/sim/engine/physics';
import { PropGrid } from '@metro/sim/engine/propGrid';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import type { CitySim } from '@metro/sim/game/citySim';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { DIFFICULTY_LEVELS, difficultyLevel } from '@metro/sim/game/content/difficulty';
import { computeAdaptivePacing } from '@metro/sim/sim/adaptivePacing';
import { applyAssistedStabilization } from '@metro/sim/sim/aiDriver';
import { DynamicObstacle, evaluateRibbonOvertake } from '@metro/sim/sim/overtakeAvoidance';
import {
  advanceRibbonIndex,
  buildTrackRibbon,
  CORRIDOR_LANE_FRACTIONS,
  corridorFractionToOffset,
  GRAVITY_MS2,
  projectOntoRibbon,
  sampleCorridorPoint,
  solveMissionRibbon,
  solveSpeedProfile,
  solveSpeedProfileInto,
} from '@metro/sim/sim/racingLine';
import { Simulation } from '@metro/sim/sim/Simulation';
import { MIDTOWN_LEVEL } from './midtown';

const DT = 1 / 60;

describe('Phase 6: TrackRibbon & Outside-Apex-Outside racing line', () => {
  test('90-degree corner widens curvature radius via outside -> inside apex -> outside trajectory', () => {
    const bend = [
      { x: 0, z: 160 },
      { x: 0, z: 80 },
      { x: 0, z: 0 },
      { x: 80, z: 0 },
      { x: 160, z: 0 },
    ];
    const ribbon = buildTrackRibbon(bend, {
      closed: false,
      stepM: 10,
      defaultHalfWidthM: 10,
      vehicleMarginM: 1.65,
      iterations: 40,
    });

    expect(ribbon.samples.length).toBeGreaterThan(20);
    // Find vertex nearest corner (0, 0)
    let cornerIdx = 0;
    let bestD = Infinity;
    for (let i = 0; i < ribbon.samples.length; i++) {
      const s = ribbon.samples[i];
      const d = Math.hypot(s.cx, s.cz);
      if (d < bestD) {
        bestD = d;
        cornerIdx = i;
      }
    }

    // Centerline normal points right (+x/+z toward inside of a right turn from -z to +x)
    const apex = ribbon.samples[cornerIdx];
    const entry = ribbon.samples[Math.max(1, cornerIdx - 4)];
    const exit = ribbon.samples[Math.min(ribbon.samples.length - 2, cornerIdx + 4)];

    // Entry swings outward (< 0), apex cuts inside (> 0), exit swings outward (< 0)
    expect(apex.racingOffsetM).toBeGreaterThan(3.0);
    expect(entry.racingOffsetM).toBeLessThan(apex.racingOffsetM - 2.0);
    expect(exit.racingOffsetM).toBeLessThan(apex.racingOffsetM - 2.0);

    // Every sample respects wall margins
    for (const s of ribbon.samples) {
      expect(s.racingOffsetM).toBeGreaterThanOrEqual(-(s.leftBoundM - 1.65) - 1e-4);
      expect(s.racingOffsetM).toBeLessThanOrEqual(s.rightBoundM - 1.65 + 1e-4);
    }

    // Optimal racing line minimum corner radius is strictly wider than centerline radius
    let minRaceR = Infinity;
    let minCenterR = Infinity;
    for (let i = 2; i < ribbon.samples.length - 2; i++) {
      minRaceR = Math.min(minRaceR, ribbon.samples[i].curvatureRadiusM);
      minCenterR = Math.min(minCenterR, ribbon.samples[i].centerCurvatureRadiusM);
    }
    expect(minRaceR).toBeGreaterThan(minCenterR);
  });

  test('S-chicane reverses lateral offset polarity across left vs right apexes', () => {
    const chicane = [
      { x: 0, z: 220 },
      { x: 0, z: 120 },
      { x: 90, z: 120 },
      { x: 90, z: 20 },
    ];
    const ribbon = buildTrackRibbon(chicane, {
      closed: false,
      stepM: 10,
      defaultHalfWidthM: 10,
      vehicleMarginM: 1.65,
      iterations: 40,
    });

    let firstTurnIdx = 0;
    let secondTurnIdx = 0;
    let d1 = Infinity;
    let d2 = Infinity;
    for (let i = 0; i < ribbon.samples.length; i++) {
      const s = ribbon.samples[i];
      const dist1 = Math.hypot(s.cx, s.cz - 120);
      const dist2 = Math.hypot(s.cx - 90, s.cz - 120);
      if (dist1 < d1) {
        d1 = dist1;
        firstTurnIdx = i;
      }
      if (dist2 < d2) {
        d2 = dist2;
        secondTurnIdx = i;
      }
    }

    expect(ribbon.samples[firstTurnIdx].racingOffsetM).toBeGreaterThan(2.0);
    expect(ribbon.samples[secondTurnIdx].racingOffsetM).toBeLessThan(-2.0);
  });

  test('spatialGrid barrier collider clamps track ribbon bounds explicitly', () => {
    const barrier: StaticBoxCollider = {
      kind: 'box',
      min: { x: 4.5, y: 0, z: -80 },
      max: { x: 8.5, y: 4, z: 80 },
    };
    const grid = new SpatialHashGrid(36);
    grid.build([barrier]);

    const straight = [
      { x: 0, z: 60 },
      { x: 0, z: -60 },
    ];
    const ribbon = buildTrackRibbon(straight, {
      closed: false,
      stepM: 10,
      defaultHalfWidthM: 10,
      vehicleMarginM: 1.65,
      spatialGrid: grid,
    });

    for (const s of ribbon.samples) {
      expect(s.rightBoundM).toBeLessThanOrEqual(4.6);
      expect(s.leftBoundM).toBeCloseTo(10, 1);
      const pt = sampleCorridorPoint(s, 9);
      expect(pt.clampedOffsetM).toBeLessThanOrEqual(s.rightBoundM - 1.65 + 1e-4);
    }
  });
});

describe('Phase 6: Backward braking curve solver v = sqrt(mu * g * R)', () => {
  test('solves lateral-G corner speed and backward braking deceleration ramp + wraps on closed loops', () => {
    // Square closed circuit with a sharp turn right after index 0
    const circuit = [
      { x: 0, z: 120 },
      { x: 0, z: 0 },
      { x: 120, z: 0 },
      { x: 120, z: 120 },
    ];
    const ribbon = buildTrackRibbon(circuit, {
      closed: true,
      stepM: 10,
      defaultHalfWidthM: 10,
      iterations: 36,
    });

    const dry = solveSpeedProfile(ribbon, {
      topSpeedMs: 55,
      mu: 1.0,
      brakeDecelMs2: 11.0,
    });
    const wet = solveSpeedProfile(ribbon, {
      topSpeedMs: 55,
      mu: 0.68,
      brakeDecelMs2: 11.0,
    });

    let minApexDry = Infinity;
    let minApexWet = Infinity;
    let brakingSamples = 0;
    for (let i = 0; i < ribbon.samples.length; i++) {
      minApexDry = Math.min(minApexDry, dry.curvatureSpeeds[i]);
      minApexWet = Math.min(minApexWet, wet.curvatureSpeeds[i]);
      if (dry.brakingZone[i]) brakingSamples++;

      // Check physical deceleration step condition: v(i)^2 <= v(i+1)^2 + 2 * a * ds
      const next = (i + 1) % ribbon.samples.length;
      const ds = Math.max(0.5, ribbon.samples[i].segLenM);
      const maxAllowed = Math.sqrt(dry.targetSpeeds[next] ** 2 + 2 * 11.0 * ds) + 1e-3;
      expect(dry.targetSpeeds[i]).toBeLessThanOrEqual(maxAllowed);
    }

    expect(brakingSamples).toBeGreaterThan(2);
    // Wet surface scales apex speed down by ~sqrt(0.68)
    expect(minApexWet).toBeLessThan(minApexDry * 0.9);
    expect(minApexWet / minApexDry).toBeCloseTo(Math.sqrt(0.68), 1);

    // Zero-allocation reuse helper produces bit-identical output
    const reused = solveSpeedProfileInto(
      ribbon,
      { topSpeedMs: 55, mu: 1.0, brakeDecelMs2: 11.0 },
      dry,
    );
    expect(reused).toBe(dry);
    expect(reused.curvatureSpeeds[0]).toBeGreaterThan(0);
  });

  test('ribbon projection & advanceRibbonIndex track progress cleanly along route', () => {
    const ribbon = buildTrackRibbon(
      [
        { x: 0, z: 100 },
        { x: 0, z: -100 },
      ],
      { closed: false, stepM: 10, defaultHalfWidthM: 10 },
    );
    const proj = projectOntoRibbon(ribbon, 3.5, 45);
    expect(proj.lateralOffsetM).toBeCloseTo(3.5, 1);
    const aheadIdx = advanceRibbonIndex(ribbon, proj.sampleIndex, 30);
    expect(aheadIdx).toBeGreaterThan(proj.sampleIndex);
    const ratio = corridorFractionToOffset(ribbon.samples[0], CORRIDOR_LANE_FRACTIONS[3]);
    expect(ratio).toBeGreaterThan(0);
    expect(GRAVITY_MS2).toBeCloseTo(9.81, 2);
  });
});

describe('Phase 6: Multi-line corridor overtaking & slipstream drafting', () => {
  test('pulls into clearest adjacent passing lane when a slow blocker sits on preferred line', () => {
    const ribbon = buildTrackRibbon(
      [
        { x: 0, z: 200 },
        { x: 0, z: -200 },
      ],
      { closed: false, stepM: 10, defaultHalfWidthM: 10 },
    );
    const sample = ribbon.samples[5];
    const blocker: DynamicObstacle = {
      id: 99,
      x: sample.cx,
      y: 0.6,
      z: sample.cz - 18,
      vx: 0,
      vz: -10,
      radius: 1.9,
      headingRad: 0,
    };

    let lat = 0;
    let sawOvertake = false;
    for (let i = 0; i < 45; i++) {
      const d = evaluateRibbonOvertake({
        selfId: 1,
        x: sample.cx,
        y: 0.6,
        z: sample.cz,
        vx: 0,
        vz: -32,
        headingRad: 0,
        preferredOffsetM: 0,
        currentOffsetM: lat,
        sample,
        targetSpeedMs: 36,
        aggression: 1.0,
        obstacles: [blocker],
        dt: DT,
      });
      lat = d.lateralOffsetM;
      if (d.overtaking) sawOvertake = true;
    }

    expect(sawOvertake).toBe(true);
    expect(Math.abs(lat)).toBeGreaterThan(2.0);
    expect(Math.abs(lat)).toBeLessThanOrEqual(sample.rightBoundM - 1.65 + 1e-4);
  });

  test('engages slipstream drafting and gap-matched speed when all lanes ahead are blocked', () => {
    const ribbon = buildTrackRibbon(
      [
        { x: 0, z: 200 },
        { x: 0, z: -200 },
      ],
      { closed: false, stepM: 10, defaultHalfWidthM: 10 },
    );
    const sample = ribbon.samples[5];
    const rollingWall: DynamicObstacle[] = [-6.5, -2.5, 0, 2.5, 6.5].map((off, idx) => ({
      id: 100 + idx,
      x: sample.cx + off,
      y: 0.6,
      z: sample.cz - 14,
      vx: 0,
      vz: -18,
      radius: 2.0,
      headingRad: 0,
    }));

    const d = evaluateRibbonOvertake({
      selfId: 1,
      x: sample.cx,
      y: 0.6,
      z: sample.cz,
      vx: 0,
      vz: -28,
      headingRad: 0,
      preferredOffsetM: 0,
      currentOffsetM: 0,
      sample,
      targetSpeedMs: 38,
      aggression: 1.0,
      obstacles: rollingWall,
      dt: DT,
    });

    expect(d.overtaking).toBe(false);
    expect(d.drafting).toBe(true);
    expect(d.draftBoost).toBeGreaterThan(1.02);
    expect(d.targetSpeedMs).toBeLessThan(24);
  });
});

describe('Phase 6: Adaptive Pacing & Assisted Steering stabilization', () => {
  test('strictly locks hidden engine/grip boosts to 1.0 while visibleToPlayer === true', () => {
    for (const { rivals: pace } of DIFFICULTY_LEVELS) {
      for (const gapMeters of [-300, -120, 0, 120, 350]) {
        const p = computeAdaptivePacing({
          gapMeters,
          visibleToPlayer: true,
          pace,
          referenceSpeedMs: 32,
        });
        expect(p.hiddenEngineBoost).toBe(1.0);
        expect(p.hiddenGripBoost).toBe(1.0);
        expect(p.shiftThrottleScale).toBeLessThanOrEqual(1.0);
        expect(p.topSpeedScale).toBe(1.0);
      }
    }
  });

  test('applies catch-up boost only when trailing far out-of-sight and eases runaway unseen leaders', () => {
    const trailingFar = computeAdaptivePacing({
      gapMeters: 250,
      visibleToPlayer: false,
      pace: difficultyLevel('hard').rivals,
      referenceSpeedMs: 28,
    });
    expect(trailingFar.hiddenEngineBoost).toBeGreaterThan(1.1);
    expect(trailingFar.hiddenGripBoost).toBeGreaterThan(1.05);

    const leadingFar = computeAdaptivePacing({
      gapMeters: -250,
      visibleToPlayer: false,
      pace: difficultyLevel('easy').rivals,
      referenceSpeedMs: 30,
    });
    expect(leadingFar.hiddenEngineBoost).toBe(1.0);
    expect(leadingFar.hiddenGripBoost).toBe(1.0);
    expect(leadingFar.topSpeedScale).toBeLessThan(0.95);
  });

  test('applyAssistedStabilization damps lateral slip without breaking physics steering mode', () => {
    const spec = getVehicleArchetype('kestrel_gt');
    const y = restRideHeight(spec);
    const vRaw = new RaycastVehicle(0, y, 0, 0, vehicleConfigFromSpec(spec));
    const vAssisted = new RaycastVehicle(0, y, 0, 0, vehicleConfigFromSpec(spec));
    vec3.set(vRaw.velocity, 14, 0, -22);
    vec3.set(vAssisted.velocity, 14, 0, -22);
    vRaw.angularVelocity.y = 3.2;
    vAssisted.angularVelocity.y = 3.2;
    vAssisted.groundedCount = 4;

    applyAssistedStabilization(vAssisted, 0, -100, DT, 0.55);
    expect(Math.abs(vAssisted.velocity.x)).toBeLessThan(Math.abs(vRaw.velocity.x));
    expect(Math.abs(vAssisted.angularVelocity.y)).toBeLessThan(Math.abs(vRaw.angularVelocity.y));

    // Assisted SteeringComponent integration in AgentLocomotionSystem runs cleanly without NaN
    const world = new ECSWorld();
    const spatialGrid = new SpatialHashGrid(36);
    spatialGrid.build([]);
    world.setResource(
      CityResource,
      new CityResource({
        spatialGrid,
        propGrid: new PropGrid([]),
        halfExtent: 400,
        roadGraph: { nodes: [] },
        getSurfaceAt: () => 'asphalt',
        groundHeightAt: () => 0,
      } as unknown as CitySim),
    );
    world.addFixedSystem(new AgentLocomotionSystem()).addFixedSystem(new AgentStaticCollisionSystem());
    const b: AgentPhysicsBody = { position: vec3.create(0, y, 0), velocity: vec3.create(), mass: spec.mass, radius: 1.6, stunTimer: 0, headingRad: 0, rideHeight: y };
    const kin = new KinematicBodyComponent(b, new RaycastVehicle(0, y, 0, 0, vehicleConfigFromSpec(spec)));
    const steer = new SteeringComponent();
    const id = world.createEntity();
    world.addComponent(id, KinematicBodyComponent, kin).addComponent(id, SteeringComponent, steer).addComponent(id, ActiveComponent, new ActiveComponent(true));

    for (let i = 0; i < 120; i++) {
      steer.seek(0, -300, 26, 3.2);
      steer.setRaceModifiers('assisted', 1.0, 1.0, 1.0);
      world.stepFixed(DT, i * DT);
    }
    expect(-kin.body.velocity.z).toBeGreaterThan(15);
    expect(Number.isFinite(kin.body.position.x)).toBe(true);
  });
});

describe('Phase 6: Midtown full-city rival racing & mission ribbon integration', () => {
  test('solveMissionRibbon builds valid Outside-Apex-Outside curves across Midtown circuit missions', () => {
    const sim = new Simulation({ level: MIDTOWN_LEVEL, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const raceMission = sim.missions.list().find((m) => m.hasRivals && m.checkpoints.length >= 2);
    expect(raceMission).toBeDefined();
    if (!raceMission) return;

    const ribbon = solveMissionRibbon(sim.city.roadGraph, raceMission.spawn, raceMission.checkpoints, {
      closed: raceMission.kind === 'circuit',
      roadGraph: sim.city.roadGraph,
      spatialGrid: sim.city.spatialGrid,
      stepM: 10,
    });
    expect(ribbon.samples.length).toBeGreaterThan(10);
    expect(ribbon.totalLengthM).toBeGreaterThan(100);
    const profile = solveSpeedProfile(ribbon, { topSpeedMs: 42, mu: 1.05, brakeDecelMs2: 11.5 });
    expect(profile.targetSpeeds.length).toBe(ribbon.samples.length);
  });

  test('rivals start in staggered multi-line slots and race cleanly with zero NaN or wall pinning', () => {
    const sim = new Simulation({ level: MIDTOWN_LEVEL, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const raceMission = sim.missions.list().find((m) => m.hasRivals && m.checkpoints.length >= 2 && !m.carClass);
    expect(raceMission).toBeDefined();
    if (!raceMission) return;

    sim.startMission(raceMission.id);
    const rivals = sim.ecs.query(RivalBrainComponent, KinematicBodyComponent, ActiveComponent);
    const activeSlots = new Set<number>();
    for (const id of rivals) {
      const r = sim.ecs.requireComponent(id, RivalBrainComponent);
      if (r.racesIn(raceMission.carClass)) activeSlots.add(r.laneSlotFraction);
    }
    expect(activeSlots.size).toBeGreaterThanOrEqual(2);

    // Kick off mission by holding throttle
    sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
    for (let step = 0; step < 300; step++) {
      sim.step(DT);
    }

    let maxRivalSpeed = 0;
    let movedCount = 0;
    for (const id of rivals) {
      if (!sim.ecs.requireComponent(id, ActiveComponent).active) continue;
      const b = sim.ecs.requireComponent(id, KinematicBodyComponent).body;
      expect(Number.isFinite(b.position.x)).toBe(true);
      expect(Number.isFinite(b.position.z)).toBe(true);
      const spd = Math.hypot(b.velocity.x, b.velocity.z);
      maxRivalSpeed = Math.max(maxRivalSpeed, spd);
      if (spd > 6) movedCount++;
    }

    expect(movedCount).toBeGreaterThan(0);
    expect(maxRivalSpeed).toBeGreaterThan(12);
  });
});
