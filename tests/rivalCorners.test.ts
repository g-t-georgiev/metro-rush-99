import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, RivalBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { RaycastVehicle, type StaticCollider } from '@metro/sim/engine/physics';
import { AiLookAhead } from '@metro/sim/sim/aiDriver';
import { raceLine } from '@metro/sim/sim/raceLine';
import { evaluateRibbonOvertake } from '@metro/sim/sim/overtakeAvoidance';
import { advanceRibbonIndex, buildTrackRibbon, sightedRibbonIndex } from '@metro/sim/sim/racingLine';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;

describe('where a rival aims', () => {
  // North for 100 m, then a right-angle turn east.
  const corner = buildTrackRibbon([{ x: 0, z: 100 }, { x: 0, z: 0 }, { x: 100, z: 0 }], { defaultHalfWidthM: 6 });
  const from = corner.samples.findIndex((s) => s.cz < 30);

  test('is short of the corner until the road beyond it is in a straight line', () => {
    const { cx, cz } = corner.samples[from];
    const aim = corner.samples[sightedRibbonIndex(corner, from, cx, cz, 0, 9, 46)];
    const far = corner.samples[advanceRibbonIndex(corner, from, 46)];
    expect(far.cx).toBeGreaterThan(10);
    expect(aim.cx).toBeLessThan(far.cx);
    expect(aim.s - corner.samples[from].s).toBeGreaterThanOrEqual(9);
  });

  test('is as far ahead as ever on a straight', () => {
    const straight = buildTrackRibbon([{ x: 0, z: 200 }, { x: 0, z: 0 }], { defaultHalfWidthM: 6 });
    expect(sightedRibbonIndex(straight, 2, 0, straight.samples[2].cz, 0, 9, 46)).toBe(advanceRibbonIndex(straight, 2, 46));
  });

  test('a line beside a wider road keeps to the width of its own', () => {
    const nodes = [
      { id: 0, x: 0, z: 100, neighbors: [1] },
      { id: 1, x: 0, z: 0, neighbors: [0] },
      { id: 2, x: 16, z: 100, neighbors: [3] },
      { id: 3, x: 16, z: 0, neighbors: [2] },
    ];
    const edges = [
      { a: 0, b: 1, halfWidth: 4, path: true },
      { a: 2, b: 3, halfWidth: 11, path: true },
    ];
    const line = buildTrackRibbon([{ x: 0, z: 100 }, { x: 0, z: 0 }], { roadGraph: { nodes, edges } as never });
    expect(Math.max(...line.samples.map((s) => Math.max(s.leftBoundM, s.rightBoundM)))).toBe(4);
  });
});

test('a rival behind parked cars that fill the road edges on instead of waiting for ever', () => {
  const road = buildTrackRibbon([{ x: 0, z: 100 }, { x: 0, z: 0 }], { defaultHalfWidthM: 4 });
  const parked = [-3, 0, 3].map((x, i) => ({ id: 10 + i, x, y: 0, z: 40, vx: 0, vz: 0, radius: 1.8, headingRad: 0 }));
  const behind = (vz: number) =>
    evaluateRibbonOvertake({
      selfId: 1, x: 0, y: 0, z: 48, vx: 0, vz: 0, headingRad: 0, preferredOffsetM: 0, currentOffsetM: 0,
      sample: road.samples[6], targetSpeedMs: 25, aggression: 1, obstacles: parked.map((o) => ({ ...o, vz })), dt: DT,
    }).targetSpeedMs;
  expect(behind(0)).toBeGreaterThan(4);
  expect(behind(0)).toBeLessThan(8);
  // One that only drives slowly is still followed at its own pace.
  expect(behind(-2)).toBeLessThan(4);
});

test("in the Chicago Loop race every rival gets round the ramp's corner and through the first gate", () => {
  const sim = new Simulation({ level: getLevel('chicago'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.traffic.density = 0;
  sim.police.enabled = false;
  sim.startMission('chicago-loop-race');
  sim.setPlayerInput({ throttle: 0.3, brake: 0, steer: 0, handbrake: false });
  for (let i = 0; i < 20; i++) sim.step(DT);
  sim.setPlayerInput({ throttle: 0, brake: 1, steer: 0, handbrake: true });
  const rivals = sim.ecs.query(RivalBrainComponent, KinematicBodyComponent).filter((id) => sim.ecs.requireComponent(id, ActiveComponent).active);
  expect(rivals.length).toBe(3);
  for (let i = 0; i < 80 / DT; i++) sim.step(DT);
  expect(rivals.map((id) => sim.ecs.requireComponent(id, RivalBrainComponent).checkpointIndex).every((k) => k >= 1)).toBe(true);
}, 15_000);

/** Starts a race with the player standing at the line, and hands over its rivals. */
function startRace(level: string, mission: string) {
  const sim = new Simulation({ level: getLevel(level), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.traffic.density = 0;
  sim.police.enabled = false;
  sim.startMission(mission);
  const { carClass } = sim.missions.getCurrentMission();
  sim.setPlayerInput({ throttle: 0.3, brake: 0, steer: 0, handbrake: false });
  for (let i = 0; i < 20; i++) sim.step(DT);
  sim.setPlayerInput({ throttle: 0, brake: 1, steer: 0, handbrake: true });
  const rivals = sim.ecs
    .query(RivalBrainComponent, KinematicBodyComponent)
    .map((id) => ({ brain: sim.ecs.requireComponent(id, RivalBrainComponent), body: sim.ecs.requireComponent(id, KinematicBodyComponent).body }))
    .filter((r) => r.brain.racesIn(carClass));
  expect(rivals.length).toBeGreaterThan(1);
  return { sim, rivals, course: sim.missions.course };
}
const speedOf = (r: { body: { velocity: { x: number; z: number } } }) => Math.hypot(r.body.velocity.x, r.body.velocity.z);

test('where the road turns back at a gate the line loops round, out on the other side of the road from in', () => {
  const { sim, course } = startRace('midtown', 'checkpoint-midtown-loop');
  const line = raceLine(sim.city, course);
  const start = line.loopStarts.get(1)!;
  expect([...line.loopStarts.keys()]).toEqual([1]);
  const from = line.points.findIndex((p) => p === start);
  const loop = line.points.slice(from, from + 7);
  expect(Math.hypot(loop[6].x - start.x, loop[6].z - start.z)).toBeGreaterThan(9);
  for (const p of loop) {
    expect(sim.city.getSurfaceAt(p.x, p.z)).toBe('asphalt');
    // Near enough to the gate to count.
    expect(line.halfWidthAt(p.x, p.z)).toBeLessThan(3);
  }
  expect(Math.min(...loop.map((p) => Math.hypot(p.x - course.gates[1].x, p.z - course.gates[1].z)))).toBeLessThan(10);
});

test('rivals swing round where the road turns back, and none stops there', () => {
  const { sim, rivals, course } = startRace('midtown', 'checkpoint-midtown-loop');
  let slowest = Infinity;
  for (let i = 0; i < 100 / DT && rivals.some((r) => r.brain.checkpointIndex < 2 || Math.hypot(r.body.position.x - course.gates[1].x, r.body.position.z - course.gates[1].z) < 60); i++) {
    sim.step(DT);
    for (const r of rivals) if (r.brain.checkpointIndex > 0) slowest = Math.min(slowest, speedOf(r));
  }
  expect(rivals.every((r) => r.brain.checkpointIndex >= 2)).toBe(true);
  expect(slowest).toBeGreaterThan(5);
}, 20_000);

test('rivals drive on past the finish and pull up clear of it and of each other', () => {
  const { sim, rivals, course } = startRace('midtown', 'checkpoint-east-side-dash');
  const finish = course.gates[course.gates.length - 1];
  const racing = new Map(rivals.map((r) => [r, Infinity]));
  for (let i = 0; i < 175 / DT && rivals.some((r) => !r.brain.finished || speedOf(r) > 0.5); i++) {
    sim.step(DT);
    // Nobody queues at the line behind those who are done.
    for (const r of rivals) if (!r.brain.finished && Math.hypot(r.body.position.x - finish.x, r.body.position.z - finish.z) < 80) racing.set(r, Math.min(racing.get(r)!, speedOf(r)));
  }
  expect(rivals.every((r) => r.brain.finished)).toBe(true);
  for (const slowest of racing.values()) expect(slowest).toBeGreaterThan(8);
  for (const r of rivals) {
    expect(speedOf(r)).toBeLessThan(0.5);
    expect(Math.hypot(r.body.position.x - finish.x, r.body.position.z - finish.z)).toBeGreaterThan(25);
    for (const o of rivals) if (o !== r) expect(Math.hypot(r.body.position.x - o.body.position.x, r.body.position.z - o.body.position.z)).toBeGreaterThan(5);
  }
}, 30_000);

test('something in the way of one half of the nose is passed on the other side, whichever way it faces', () => {
  const eyes = new AiLookAhead();
  // Facing north; a post's end, or a rail's, just left or right of the middle, with the target dead ahead.
  const steer = (x: number) => {
    const post: StaticCollider = { kind: 'box', min: { x: x - 0.2, y: 0, z: -12 }, max: { x: x + 0.2, y: 2, z: -11 } };
    const car = new RaycastVehicle(0, 0.6, 0);
    car.forwardSpeedMs = 15;
    const out = { throttle: 1, brake: 0, steer: 0, handbrake: false };
    eyes.apply(car, { queryRadius: () => [post] }, 0, -60, out);
    return out.steer;
  };
  expect(steer(-1.1)).toBeLessThan(0);
  expect(steer(1.1)).toBeGreaterThan(0);
});
