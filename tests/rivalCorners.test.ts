import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, RivalBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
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
