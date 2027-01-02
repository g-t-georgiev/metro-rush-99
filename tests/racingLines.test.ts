import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, RoamerBrainComponent } from '@metro/sim/ecs/components';
import { drivingRules } from '@metro/sim/game/content/drivingRules';
import { RouteKeeper } from '@metro/sim/ecs/routeKeeper';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { difficultyLevel } from '@metro/sim/game/content/difficulty';
import { getLevel } from '@metro/sim/game/content/levels';
import { RACER_TUNING } from '@metro/sim/game/content/racerTuning';
import { junctionsWithWaysOn, planRoadRoute } from '@metro/sim/game/roadRoute';
import { aimOnLine, lateralAt, lineSpeed } from '@metro/sim/sim/lineFollow';
import { behindOnLine, keepRight, type LineDriver, type MovingCar } from '@metro/sim/sim/linePass';
import { buildTrackRibbon, projectOntoRibbon, solveSpeedProfile } from '@metro/sim/sim/racingLine';
import { SpatialHashGrid, type StaticCollider } from '@metro/sim/engine/physics';
import { RoadCorridor } from '@metro/sim/sim/roadCorridor';
import { Simulation } from '@metro/sim/sim/Simulation';

const { line: LINE } = RACER_TUNING;
const BESIDE_M = drivingRules('rival').besideM;
const wide = (roadM: number) => () => ({ left: { roadM, lineM: roadM }, right: { roadM, lineM: roadM } });
/** A straight road to the north, 8 m to either side, rising by `climb` over its 200 m. */
const straight = (climb = 0) => buildTrackRibbon([{ x: 0, z: 0, y: 0 }, { x: 0, z: -200, y: climb }], { stepM: 5, roomAt: wide(8) });
const driver = (over: Partial<LineDriver> = {}): LineDriver => ({ y: 0.6, speedMs: 30, halfWidth: 1, halfLength: 2.2, offLineM: 0, wantedM: 0, sideM: 0, ...over });
const car = (x: number, z: number, vx: number, vz: number, y = 0.6): MovingCar => ({ id: 2, x, y, z, vx, vz, headingRad: Math.atan2(-vx, -vz), halfLength: 2.2, halfWidth: 1 });

describe('a racing line', () => {
  test('goes wide into a bend, clips the inside and runs out wide', () => {
    const ribbon = buildTrackRibbon([{ x: 0, z: 0 }, { x: 0, z: -150 }, { x: 150, z: -150 }], { stepM: 5, roomAt: wide(8) });
    const offs = ribbon.samples.map((s) => s.racingOffsetM);
    const apex = offs.indexOf(Math.max(...offs));
    // The road's middle is rounded off already, so the inside is not far from it.
    expect(offs[apex]).toBeGreaterThan(1.5);
    expect(Math.min(...offs.slice(0, apex))).toBeLessThan(-2);
    expect(Math.min(...offs.slice(apex))).toBeLessThan(-2);
    const sharpest = Math.max(...ribbon.samples.map((s) => Math.abs(s.curvatureSigned)));
    expect(sharpest).toBeLessThan(1 / 20);
  });

  test('has no kink where the road turns sharply, however wide it is', () => {
    for (const roadM of [5, 8, 12]) {
      const { samples } = buildTrackRibbon([{ x: 0, z: 0 }, { x: 0, z: -150 }, { x: 150, z: -150 }], { stepM: 5, roomAt: wide(roadM) });
      for (let i = 1; i < samples.length; i++) {
        const [a, b] = [samples[i - 1], samples[i]];
        // Its points go on along the road, and never fall together or turn back.
        expect((b.rx - a.rx) * (a.tx + b.tx) + (b.rz - a.rz) * (a.tz + b.tz)).toBeGreaterThan(1);
        expect(Math.abs(b.curvatureSigned)).toBeLessThan(1 / 13);
      }
    }
  });

  test('is slow for a bend before it, and only as long as it has to be', () => {
    const ribbon = buildTrackRibbon([{ x: 0, z: 0 }, { x: 0, z: -200 }, { x: 60, z: -200 }], { stepM: 5, roomAt: wide(6) });
    const profile = solveSpeedProfile(ribbon, { topSpeedMs: 45, mu: 1, brakeDecelMs2: 10 });
    const at = (z: number) => lineSpeed(ribbon, profile, projectOntoRibbon(ribbon, 0, z), 40);
    expect(at(-20)).toBe(45);
    expect(at(-150)).toBeLessThan(40);
    expect(at(-180)).toBeLessThan(at(-150));
  });

  test('keeps a car that goes off it to pass on the asphalt', () => {
    const ribbon = straight();
    const s = ribbon.samples[5];
    expect(lateralAt(s, 20, false)).toBeLessThan(s.rightBoundM);
    expect(lateralAt(s, -20, false)).toBeGreaterThan(-s.leftBoundM);
    const aim = { x: 0, z: 0 };
    expect(aimOnLine(ribbon, projectOntoRibbon(ribbon, 0, -50), 20, 3, false, aim)).toBe(false);
    expect(aim.x).toBeCloseTo(3, 1);
    expect(aim.z).toBeCloseTo(-70, 0);
  });
});

describe('cars on the line ahead', () => {
  const at = (ribbon = straight()) => projectOntoRibbon(ribbon, 0, -20);

  test('brakes behind a slower one, not for one in the next lane', () => {
    const ribbon = straight();
    expect(behindOnLine(ribbon, at(ribbon), driver(), 1, [car(0, -45, 0, -10)], 10)).toBeLessThan(30);
    expect(behindOnLine(ribbon, at(ribbon), driver(), 1, [car(4, -45, 0, -10)], 10)).toBe(Infinity);
  });

  test('brakes for one that crosses the road, even if it should be gone by then', () => {
    const ribbon = straight();
    expect(behindOnLine(ribbon, at(ribbon), driver(), 1, [car(-3, -45, 3, 0)], 10)).toBeLessThan(25);
    // It has crossed already.
    expect(behindOnLine(ribbon, at(ribbon), driver(), 1, [car(6, -45, 3, 0)], 10)).toBe(Infinity);
  });

  test('brakes in time for one it steers back in behind, but fights one it races for the place', () => {
    const ribbon = straight();
    // Still beside it, on its way back to the line.
    const back = driver({ offLineM: 3.5, sideM: 0 });
    const slow = car(0, -60, 0, -8);
    expect(behindOnLine(ribbon, at(ribbon), back, 1, [slow], 10)).toBeLessThan(35);
    expect(behindOnLine(ribbon, at(ribbon), back, 1, [{ ...slow, racing: true }], 10)).toBe(Infinity);
    // Past it on the way out, it goes by at speed.
    expect(behindOnLine(ribbon, at(ribbon), driver({ offLineM: 3.5, sideM: 3.5 }), 1, [slow], 10)).toBe(Infinity);
    // And it allows for the time it takes to react.
    expect(behindOnLine(ribbon, at(ribbon), back, 1, [slow], 10, 0.2)).toBeLessThan(behindOnLine(ribbon, at(ribbon), back, 1, [slow], 10));
  });

  test('in a race it brakes for one that crosses only on its own way', () => {
    const ribbon = straight();
    const over = { offLineM: 6, sideM: 0 };
    const crosser = car(-3, -45, 3, 0);
    expect(behindOnLine(ribbon, at(ribbon), driver(over), 1, [crosser], 10)).toBeLessThan(30);
    expect(behindOnLine(ribbon, at(ribbon), driver({ ...over, racing: true }), 1, [crosser], 10)).toBe(Infinity);
    expect(behindOnLine(ribbon, at(ribbon), driver({ racing: true }), 1, [crosser], 10)).toBeLessThan(30);
  });

  test('sees one further up a ramp, and none on the road below it', () => {
    const ramp = straight(20);
    const me = driver({ y: 2.6 });
    expect(behindOnLine(ramp, at(ramp), me, 1, [car(0, -50, 0, -5, 5.6)], 10)).toBeLessThan(30);
    expect(behindOnLine(ramp, at(ramp), me, 1, [car(0, -50, 0, -5, 0.6)], 10)).toBe(Infinity);
  });

  test('keeps to the right of one that comes the other way, and on the road', () => {
    const ribbon = straight();
    const over = keepRight(ribbon, at(ribbon), driver(), 1, [car(0, -90, 0, 25)], LINE.oncoming)!;
    expect(over).toBeGreaterThan(2);
    expect(keepRight(ribbon, at(ribbon), driver(), 1, [car(5, -90, 0, 25)], LINE.oncoming)).toBeNull();
    expect(keepRight(ribbon, at(ribbon), driver(), 1, [car(4, -90, 0, 25)], LINE.oncoming) ?? 0).toBeLessThanOrEqual(7);
    expect(keepRight(ribbon, at(ribbon), driver(), 1, [car(-4, -90, 0, 25)], LINE.oncoming)).toBeNull();
  });
});

describe('the room a line has in the city', () => {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  const { city } = sim;

  test('is the road and a strip beside it, dry, level and never through a wall', () => {
    const corridor = new RoadCorridor(city, BESIDE_M);
    const { nodes, edges = [] } = city.roadGraph;
    let strips = 0;
    for (const e of edges.filter((_, i) => i % 9 === 0)) {
      const [a, b] = [nodes[e.a], nodes[e.b]];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len < 20) continue;
      const [tx, tz] = [(b.x - a.x) / len, (b.z - a.z) / len];
      const [x, z] = [(a.x + b.x) / 2, (a.z + b.z) / 2];
      const y = ((a.y ?? 0) + (b.y ?? 0)) / 2;
      const room = corridor.roomAt(x, z, tx, tz, 2.5, y);
      for (const [side, sx, sz] of [[room.left, tz, -tx], [room.right, -tz, tx]] as const) {
        expect(side.lineM).toBeLessThanOrEqual(side.roadM + BESIDE_M + 1e-6);
        if (side.lineM <= side.roadM) continue;
        strips++;
        expect(y).toBeLessThan(0.5);
        expect(city.getSurfaceAt(x + sx * side.lineM, z + sz * side.lineM, 0)).not.toBe('water');
      }
    }
    expect(strips).toBeGreaterThan(50);
  });

  test('ends well beside a rail that begins further on, and only there', () => {
    const rail = (x: number, z: number): StaticCollider => ({ kind: 'box', min: { x: x - 0.1, y: 0, z: z - 4 }, max: { x: x + 0.1, y: 1, z: z + 4 }, barrier: { x: -1, z: 0 } });
    const grid = new SpatialHashGrid(36);
    grid.build([rail(5.5, -60)]);
    const street = { nodes: [{ id: 0, x: 0, z: 0, y: 0 }, { id: 1, x: 0, z: -200, y: 0 }], edges: [{ a: 0, b: 1, halfWidth: 6 }] };
    const open = { roadGraph: street, spatialGrid: grid, getSurfaceAt: () => 'asphalt', groundHeightAt: () => 0 } as unknown as typeof city;
    const at = (z: number) => new RoadCorridor(open, BESIDE_M).roomAt(0, z, 0, -1, 2.5);
    expect(at(-10).right.lineM).toBeGreaterThan(6);
    expect(at(-40).right.lineM).toBeLessThan(4);
    expect(at(-40).left.lineM).toBeGreaterThan(6);
    // Past it the road is open again.
    expect(at(-80).right.lineM).toBeGreaterThan(6);
  });

  test('street racers go on from where they were going, and never back', () => {
    const { nodes } = city.roadGraph;
    const on = junctionsWithWaysOn(city.roadGraph);
    const places = nodes.filter((n) => on.has(n.id) && (n.y ?? 0) < 0.3);
    const ways = new RouteKeeper(drivingRules('racer'));
    let went = 0;
    for (let i = 0; i < 40; i++) {
      const [from, mid, to] = [0, 1, 2].map((k) => places[(i * 37 + k * 211) % places.length]);
      const route = planRoadRoute(city.roadGraph, from.x, from.z, mid.x, mid.z, 40, { from: from.y ?? 0, to: mid.y ?? 0 });
      if (route.length < 3) continue;
      const d = { route, routeIndex: 1, offWaySec: 0, wedgeX: 0, wedgeZ: 0, wedges: 0, backing: false };
      const before = route.slice(0, -1);
      if (!ways.goOn(city, d, mid.id, to.id)) continue;
      went++;
      expect(d.route.slice(0, before.length - 1)).toEqual(before.slice(0, -1));
      const at = d.route.findIndex((p) => p.node === mid.id);
      expect(d.route[at + 1].node).not.toBe(d.route[at - 1].node);
    }
    expect(went).toBeGreaterThan(20);
  });

  test('no way on from a dead end, nor from a street that leads only to one', () => {
    const { nodes } = city.roadGraph;
    const on = junctionsWithWaysOn(city.roadGraph);
    for (const n of nodes) {
      if (n.neighbors.length < 2) expect(on.has(n.id)).toBe(false);
      if (on.has(n.id)) expect(n.neighbors.filter((q) => on.has(q)).length).toBeGreaterThan(1);
    }
  });
});

describe('how fast they are', () => {
  test('each difficulty is harder than the one before it', () => {
    const [easy, normal, hard] = (['easy', 'normal', 'hard'] as const).map(difficultyLevel);
    for (const [a, b] of [[easy, normal], [normal, hard]]) {
      expect(b.rivals.topSpeedFactor).toBeGreaterThan(a.rivals.topSpeedFactor);
      expect(b.rivals.cornering).toBeGreaterThan(a.rivals.cornering);
      expect(b.rivals.braking).toBeLessThan(a.rivals.braking);
      expect(b.street.topSpeed).toBeGreaterThan(a.street.topSpeed);
      expect(b.street.cornering).toBeGreaterThan(a.street.cornering);
    }
  });

  // They used to crawl through bends and came to 19 to 21 m/s.
  test('street racers get about the city at a good pace', () => {
    const sim = new Simulation({ level: getLevel('chicago'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    let run = 0;
    let steps = 0;
    for (let i = 0; i < 90 * 60; i++) {
      sim.step(1 / 60);
      if (i < 600) continue;
      for (const id of sim.ecs.query(RoamerBrainComponent, KinematicBodyComponent, ActiveComponent)) {
        if (!sim.ecs.requireComponent(id, ActiveComponent).active) continue;
        const { velocity } = sim.ecs.requireComponent(id, KinematicBodyComponent).body;
        run += Math.hypot(velocity.x, velocity.z);
        steps++;
      }
    }
    expect(run / steps).toBeGreaterThan(22);
  }, 30_000);
});
