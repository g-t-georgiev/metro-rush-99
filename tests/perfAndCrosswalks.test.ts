import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { AgentLocomotionSystem, AgentTrafficCollisionSystem } from '@metro/sim/ecs/agentSystems';
import { AgentVisualSyncSystem } from '../src/ecs/agentVisualSystems';
import { PedestrianAISystem } from '@metro/sim/ecs/aiSystems';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PedestrianBrainComponent,
  PlayerVehicleComponent,
  SteeringComponent,
} from '@metro/sim/ecs/components';
import { RenderableComponent } from '../src/ecs/presentationComponents';
import { AgentCrashEvent, AgentPropSmashEvent } from '@metro/sim/ecs/events';
import { CityResource } from '@metro/sim/ecs/resources';
import { mat4, vec3 } from '@metro/sim/engine/math';
import {
  AgentPhysicsBody,
  DynamicPropBody,
  RaycastVehicle,
  resolveAgentAgentCollision,
  resolveAgentPropCollision,
} from '@metro/sim/engine/physics';
import { PropGrid } from '@metro/sim/engine/propGrid';
import type { RenderItem } from '../src/engine/renderer';
import { Camera } from '@metro/sim/engine/scene';
import type { CityRoadNode, CityWorld } from '../src/game/cityBuilder';
import { midtownRoadNodes } from './midtown';
import {
  cityCrosswalks,
  CROSSING_SPEED,
  CROSSWALK_OFFSET_M,
  CROSSWALK_WIDTH_M,
  crosswalkSpan,
  junctionLegs,
  mayStartCrossing,
  redSecondsLeft,
} from '@metro/sim/game/crosswalks';
import { isSignalized, SIGNAL_CYCLE_SEC, signalLight, STOP_LINE_M } from '@metro/sim/game/trafficRules';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';

const DT = 1 / 60;

function body(x: number, z: number, mass = 1400, radius = 1.7): AgentPhysicsBody {
  return {
    position: vec3.create(x, 0.7, z),
    velocity: vec3.create(),
    mass,
    radius,
    stunTimer: 0,
    headingRad: 0,
  };
}

function prop(id: number, x: number, z: number): DynamicPropBody {
  return {
    id,
    kind: 'crate',
    position: vec3.create(x, 0.65, z),
    prevPosition: vec3.create(x, 0.65, z),
    homePosition: vec3.create(x, 0.65, z),
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    prevRotation: { x: 0, y: 0, z: 0, w: 1 },
    homeRotation: { x: 0, y: 0, z: 0, w: 1 },
    velocity: vec3.create(),
    angularVelocity: vec3.create(),
    halfExtents: vec3.create(0.65, 0.65, 0.65),
    radius: 0.9,
    mass: 30,
    hitOnce: false,
    jointBroken: false,
    tint: [1, 1, 1, 1],
  };
}

function renderItem(): RenderItem {
  return {
    mesh: {} as RenderItem['mesh'],
    texture: {} as WebGLTexture,
    worldMatrix: mat4.create(),
    tint: [1, 1, 1, 1],
    boundingCenter: vec3.create(),
    boundingScale: 1,
  };
}

describe('PropGrid', () => {
  test('returns the props near a point and none far away', () => {
    const props = [prop(0, 0, 0), prop(1, 5, 3), prop(2, 100, 100), prop(3, -30, 0)];
    const grid = new PropGrid(props);
    const out: DynamicPropBody[] = [];
    const ids = grid.query(1, 1, 6, out).map((p) => p.id);
    expect(ids).toContain(0);
    expect(ids).toContain(1);
    expect(ids).not.toContain(2);
    expect(ids).not.toContain(3);
  });

  test('a prop that moved is found at its new place after a rebuild', () => {
    const p = prop(0, 0, 0);
    const grid = new PropGrid([p]);
    p.position.x = 200;
    grid.rebuild();
    const out: DynamicPropBody[] = [];
    expect(grid.query(0, 0, 4, out)).toHaveLength(0);
    expect(grid.query(200, 0, 4, out)).toHaveLength(1);
  });

  test('finds props across negative cells and on cell borders', () => {
    const props = [prop(0, -8, -8), prop(1, -0.01, 0), prop(2, 7.99, 0)];
    const grid = new PropGrid(props);
    const out: DynamicPropBody[] = [];
    expect(grid.query(0, 0, 9, out)).toHaveLength(3);
  });
});

describe('AI vehicles hitting each other and props', () => {
  test('two overlapping cars are pushed apart and a head-on closing speed bounces back', () => {
    const a = body(0, 0);
    const b = body(2, 0);
    a.velocity.x = 10;
    b.velocity.x = -10;
    resolveAgentAgentCollision(a, b);
    expect(b.position.x - a.position.x).toBeCloseTo(a.radius + b.radius, 5);
    expect(a.velocity.x).toBeLessThan(0);
    expect(b.velocity.x).toBeGreaterThan(0);
  });

  test('the heavier body moves less', () => {
    const bus = body(0, 0, 9000);
    const car = body(2, 0, 1200);
    resolveAgentAgentCollision(bus, car);
    expect(Math.abs(bus.position.x)).toBeLessThan(Math.abs(car.position.x - 2));
  });

  test('a moving car launches a crate; a stopped car only nudges it', () => {
    const fast = body(0, 0);
    fast.velocity.z = -20;
    const crate = prop(1, 0, -2);
    expect(resolveAgentPropCollision(fast, crate)).toBe(true);
    expect(crate.velocity.y).toBeGreaterThan(0);
    expect(crate.velocity.z).toBeLessThan(-10);

    const parked = body(0, 0);
    const crate2 = prop(2, 0, -2);
    expect(resolveAgentPropCollision(parked, crate2)).toBe(true);
    expect(crate2.velocity.y).toBe(0);
    expect(crate2.position.z).toBeLessThan(-2);
  });

  test('the collision system separates cars and knocks props in the grid', () => {
    const world = new ECSWorld();
    const crate = prop(7, 10, 0);
    const city = { propGrid: new PropGrid([crate]) } as unknown as CityWorld;
    world.setResource(CityResource, new CityResource(city));
    world.addFixedSystem(new AgentTrafficCollisionSystem());
    const a = body(0, 0);
    const b = body(1, 0);
    const c = body(10, 1.5);
    c.velocity.z = -15;
    for (const bb of [a, b, c]) {
      const id = world.createEntity();
      world
        .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(bb))
        .addComponent(id, ActiveComponent, new ActiveComponent(true));
    }
    world.stepFixed(DT, 0);
    expect(Math.hypot(b.position.x - a.position.x, b.position.z - a.position.z)).toBeGreaterThanOrEqual(3.39);
    expect(crate.velocity.y).toBeGreaterThan(0);
    // Heard by the game world: the smashed crate, but no crash for two cars at rest.
    expect(world.events.read(AgentPropSmashEvent).length).toBe(1);
    expect(world.events.read(AgentCrashEvent).length).toBe(0);
  });

  test('two AI cars meeting fast send a crash event where they met', () => {
    const world = new ECSWorld();
    world.addFixedSystem(new AgentTrafficCollisionSystem());
    const a = body(0, 0);
    const b = body(2, 0);
    a.velocity.x = 8;
    b.velocity.x = -8;
    for (const bb of [a, b]) {
      const id = world.createEntity();
      world
        .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(bb))
        .addComponent(id, ActiveComponent, new ActiveComponent(true));
    }
    world.stepFixed(DT, 0);
    const crashes = world.events.read(AgentCrashEvent);
    expect(crashes.length).toBe(1);
    expect(crashes[0].impactSpeed).toBeCloseTo(16, 5);
    expect(crashes[0].x).toBeCloseTo((a.position.x + b.position.x) / 2, 5);
  });
});

describe('smoothing above 60 Hz', () => {
  test('traffic is drawn between its last two steps, by alpha', () => {
    const world = new ECSWorld();
    world.addFixedSystem(new AgentLocomotionSystem());
    world.addRenderSystem(new AgentVisualSyncSystem());
    const b = body(0, 0);
    b.velocity.x = 30;
    const id = world.createEntity();
    const item = renderItem();
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(b))
      .addComponent(id, SteeringComponent, new SteeringComponent())
      .addComponent(id, ActiveComponent, new ActiveComponent(true))
      .addComponent(id, RenderableComponent, new RenderableComponent([item]));

    world.stepFixed(DT, 0);
    const kin = world.requireComponent(id, KinematicBodyComponent);
    expect(kin.prevX).toBe(0);
    expect(b.position.x).toBeGreaterThan(0);

    world.stepRender(0, DT, 0);
    expect(item.worldMatrix[12]).toBeCloseTo(0, 5);
    world.stepRender(0.5, DT, 0);
    expect(item.worldMatrix[12]).toBeCloseTo(b.position.x * 0.5, 5);
    world.stepRender(1, DT, 0);
    expect(item.worldMatrix[12]).toBeCloseTo(b.position.x, 5);
  });

  test('a teleport snaps instead of gliding across the map', () => {
    const world = new ECSWorld();
    world.addRenderSystem(new AgentVisualSyncSystem());
    const b = body(0, 0);
    const id = world.createEntity();
    const item = renderItem();
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(b))
      .addComponent(id, ActiveComponent, new ActiveComponent(true))
      .addComponent(id, RenderableComponent, new RenderableComponent([item]));
    b.position.x = 300;
    world.stepRender(0.1, DT, 0);
    expect(item.worldMatrix[12]).toBeCloseTo(300, 5);
  });

  test('pedestrians are drawn between their last two steps too', () => {
    const world = new ECSWorld();
    const car = new RaycastVehicle(500, 0.85, 500, 0);
    car.applyArchetype(getVehicleArchetype('kestrel_gt'));
    world.addComponent(
      world.createEntity(),
      PlayerVehicleComponent,
      new PlayerVehicleComponent(car),
    );
    world.addFixedSystem(new PedestrianAISystem());
    world.addRenderSystem(new AgentVisualSyncSystem());
    const ped = new PedestrianBrainComponent({ x: 0, y: 0, z: 0 }, { x: 40, y: 0, z: 0 }, 2);
    const item = renderItem();
    const id = world.createEntity();
    world
      .addComponent(id, PedestrianBrainComponent, ped)
      .addComponent(id, RenderableComponent, new RenderableComponent([item]));
    for (let i = 0; i < 30; i++) world.stepFixed(DT, i * DT);
    const mid = (ped.prevPosition.x + ped.position.x) / 2;
    expect(ped.position.x).toBeGreaterThan(ped.prevPosition.x);
    world.stepRender(0.5, DT, 0);
    expect(item.worldMatrix[12]).toBeCloseTo(mid, 5);
  });
});

describe('rear-view mirror camera', () => {
  test('a mirrored camera flips left and right only', () => {
    const plain = new Camera();
    const mirror = new Camera();
    mirror.mirrored = true;
    for (const c of [plain, mirror]) {
      vec3.set(c.position, 0, 2, 0);
      vec3.set(c.target, 0, 2, -10);
      c.updateMatrices();
    }
    expect(mirror.projMatrix[0]).toBeCloseTo(-plain.projMatrix[0], 6);
    for (let i = 1; i < 16; i++) expect(mirror.projMatrix[i]).toBeCloseTo(plain.projMatrix[i], 6);
  });
});

describe('crosswalks', () => {
  const nodes = midtownRoadNodes();
  const junction = nodes.find((n) => isSignalized(n) && n.neighbors.length === 4)!;
  const tee = nodes.find((n) => isSignalized(n) && n.neighbors.length === 3)!;

  test('a four-way junction has four crosswalks, a T-junction three', () => {
    expect(junctionLegs(junction, nodes)).toEqual(['n', 's', 'e', 'w']);
    expect(junctionLegs(tee, nodes)).toHaveLength(3);
  });

  test('each crosswalk spans the road just inside the stop line and crosses one traffic axis', () => {
    const n = crosswalkSpan(junction, 'n');
    expect(n.a.z).toBe(junction.z - CROSSWALK_OFFSET_M);
    expect(n.b.z).toBe(n.a.z);
    expect(n.b.x - n.a.x).toBeGreaterThan(20); // curb to curb over a 20 m road
    expect(n.trafficAxis).toBe('ns');
    expect(crosswalkSpan(junction, 'e').trafficAxis).toBe('ew');
    // A car stopped at the stop line (about 2.3 m to its nose) stays off the stripes.
    expect(STOP_LINE_M - 2.5).toBeGreaterThan(CROSSWALK_OFFSET_M + CROSSWALK_WIDTH_M / 2);
  });

  test('the city list skips crosswalks that would be painted off the road', () => {
    const all = cityCrosswalks(nodes);
    const skipped = cityCrosswalks(nodes, (x, z) => Math.abs(x - junction.x) < 20 && Math.abs(z - junction.z) < 20);
    expect(all.length).toBeGreaterThan(80);
    expect(all.length - skipped.length).toBe(4);
    expect(skipped.some((c) => c.node === junction)).toBe(false);
  });

  test('red time left counts down and is zero unless the light is red', () => {
    let sawRed = false;
    for (let t = 0; t < SIGNAL_CYCLE_SEC; t += 0.25) {
      const left = redSecondsLeft(junction, 'ns', t);
      if (signalLight(junction, 'ns', t) !== 'red') {
        expect(left).toBe(0);
        continue;
      }
      sawRed = true;
      expect(left).toBeGreaterThan(0);
      // Still red just before it runs out.
      expect(signalLight(junction, 'ns', t + left - 0.01)).toBe('red');
      expect(signalLight(junction, 'ns', t + left + 0.01)).toBe('green');
    }
    expect(sawRed).toBe(true);
  });

  test('people step off only on red with time to reach the far curb', () => {
    const span = crosswalkSpan(junction, 'n');
    const crossSec = Math.hypot(span.b.x - span.a.x, span.b.z - span.a.z) / CROSSING_SPEED;
    let allowedSomewhere = false;
    for (let t = 0; t < SIGNAL_CYCLE_SEC; t += 0.1) {
      if (!mayStartCrossing(junction, span, t)) continue;
      allowedSomewhere = true;
      for (let s = 0; s <= crossSec; s += 0.5) expect(signalLight(junction, 'ns', t + s)).toBe('red');
    }
    expect(allowedSomewhere).toBe(true);
  });

  test('a crossing pedestrian waits at the curb, then crosses while traffic is red', () => {
    const world = new ECSWorld();
    const car = new RaycastVehicle(900, 0.85, 900, 0);
    car.applyArchetype(getVehicleArchetype('kestrel_gt'));
    world.addComponent(
      world.createEntity(),
      PlayerVehicleComponent,
      new PlayerVehicleComponent(car),
    );
    world.addFixedSystem(new PedestrianAISystem());
    const span = crosswalkSpan(junction, 'n');
    const ped = new PedestrianBrainComponent(
      { x: span.a.x, y: 0, z: span.a.z },
      { x: span.b.x, y: 0, z: span.b.z },
      CROSSING_SPEED,
    );
    ped.crossing = { node: junction as CityRoadNode, span };
    world.addComponent(world.createEntity(), PedestrianBrainComponent, ped);

    // Start at a moment when stepping off is not allowed.
    let t = 0;
    while (mayStartCrossing(junction, span, t)) t += 0.1;
    let left = false;
    for (let i = 0; i < SIGNAL_CYCLE_SEC * 60; i++, t += DT) {
      world.stepFixed(DT, t);
      const offCurb = ped.walkT > 0 && ped.walkT < 1;
      if (offCurb) {
        // Everyone on the road is there on a red for the crossed traffic.
        expect(signalLight(junction, 'ns', t)).toBe('red');
        left = true;
      }
    }
    expect(left).toBe(true);
  });
});
