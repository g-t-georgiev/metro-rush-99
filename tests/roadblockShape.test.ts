import { describe, expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { POLICE_TUNING, policeTuningFor } from '@metro/sim/game/content/policeTuning';
import type { RoadblockSite, RoadblockSlot } from '@metro/sim/game/policeTactics';
import { distanceToCar, gapBetween, roadblockSlots } from '@metro/sim/game/roadblockShape';
import { VEHICLE_ROSTER } from '@metro/sim/game/vehicles';

const tuning = POLICE_TUNING.roadblock;
const CAR = { lengthM: 4.44, widthM: 1.96 };
const WIDTHS = [6, 7, 8, 8.5, 9, 9.5, 10, 11, 12, 13, 14, 16, 18, 20, 23];
/** Runs askew over the map, so a mix-up of x and z shows. */
const site = (widthM: number): RoadblockSite => ({ x: 40, z: -25, dirX: 0.6, dirZ: 0.8, halfWidth: widthM / 2 });

/** A car's corners, in metres across the road and along it. */
function box(s: RoadblockSlot, at: RoadblockSite): [number, number][] {
  const f = [-Math.sin(s.headingRad), -Math.cos(s.headingRad)];
  return ([[1, 1], [1, -1], [-1, -1], [-1, 1]] as const).map(([l, w]) => {
    const x = s.x + (f[0] * l * CAR.lengthM - f[1] * w * CAR.widthM) / 2 - at.x;
    const z = s.z + (f[1] * l * CAR.lengthM + f[0] * w * CAR.widthM) / 2 - at.z;
    return [-x * at.dirZ + z * at.dirX, x * at.dirX + z * at.dirZ];
  });
}

/** Whether something this wide finds a way from one side of the cars to the other without leaving the road. */
function wayThrough(boxes: [number, number][][], roadM: number, wideM: number): boolean {
  const cell = 0.1;
  const reach = 7;
  const cols = Math.floor((roadM - wideM) / cell) + 1;
  const rows = Math.round((2 * reach) / cell);
  if (cols < 1) return false;
  const free = (c: number, r: number) => {
    const p: [number, number] = [-roadM / 2 + wideM / 2 + c * cell, -reach + r * cell];
    return boxes.every((b) => distanceToCar(p, b) >= wideM / 2);
  };
  const seen = new Set<number>();
  const open = Array.from({ length: cols }, (_, c) => c);
  while (open.length > 0) {
    const k = open.pop()!;
    if (seen.has(k)) continue;
    const c = k % cols;
    const r = (k - c) / cols;
    if (!free(c, r)) continue;
    if (r === rows - 1) return true;
    seen.add(k);
    if (c > 0) open.push(k - 1);
    if (c < cols - 1) open.push(k + 1);
    if (r > 0) open.push(k - cols);
    open.push(k + cols);
  }
  return false;
}

/** The width of the widest thing that gets through, to 5 cm. */
function widestWay(boxes: [number, number][][], roadM: number): number {
  let lo = 0;
  let hi = roadM;
  while (hi - lo > 0.05) {
    const mid = (lo + hi) / 2;
    if (wayThrough(boxes, roadM, mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

describe('the shape of a roadblock', () => {
  const widths = VEHICLE_ROSTER.map((v) => 2 * v.halfWidth);
  const [narrowest, usual, widest] = [Math.min(...widths), 1.92, Math.max(...widths)];
  const tiers = Object.keys(POLICE_TUNING.tiers);

  test('there is one way through, as much wider than the car as the difficulty says', () => {
    for (const tier of tiers) {
      const rules = policeTuningFor(tier).roadblock;
      const [least, most] = rules.openMarginM;
      for (const carM of [narrowest, usual, widest]) {
        for (const roadM of WIDTHS) {
          const at = site(roadM);
          for (let seed = 0; seed < 4; seed++) {
            const slots = roadblockSlots(at, CAR, carM, rules, createRng(seed));
            if (!slots) continue;
            const way = widestWay(slots.map((s) => box(s, at)), roadM);
            // To the 10 cm the search steps by.
            if (way < carM + least - 0.15 || way > carM + most + 0.15) throw new Error(`${tier}, ${roadM} m road, seed ${seed}: ${way.toFixed(2)} m for a car ${carM.toFixed(2)} m wide`);
          }
        }
      }
    }
  }, 30_000);

  test('no two cars overlap and none stands off the road', () => {
    for (const tier of tiers) {
      for (const roadM of WIDTHS) {
        const at = site(roadM);
        for (let seed = 0; seed < 200; seed++) {
          const boxes = (roadblockSlots(at, CAR, usual, policeTuningFor(tier).roadblock, createRng(seed)) ?? []).map((s) => box(s, at));
          for (let i = 0; i < boxes.length; i++) {
            for (let j = 0; j < i; j++) expect(gapBetween(boxes[i], boxes[j])).toBeGreaterThan(0.05);
            for (const [across, along] of boxes[i]) {
              expect(Math.abs(across)).toBeLessThan(roadM / 2 + 0.01);
              expect(Math.abs(along)).toBeLessThan(8);
            }
          }
        }
      }
    }
  });

  test('every usual street can be blocked: by one car where it is narrow, by more where it is wide', () => {
    for (const tier of tiers) {
      const cars = [7, 10, 13, 16, 20].map((roadM) => roadblockSlots(site(roadM), CAR, usual, policeTuningFor(tier).roadblock, createRng(3))?.length ?? 0);
      expect(cars[0]).toBe(1);
      expect(cars[1]).toBeLessThanOrEqual(2);
      expect(cars[4]).toBeGreaterThanOrEqual(3);
      expect([...cars].sort((a, b) => a - b)).toEqual(cars);
    }
    expect(roadblockSlots(site(40), CAR, usual, tuning, createRng(1))).toBeNull();
  });

  test('the way through is not always in the same place, nor the cars; the same numbers give the same roadblock', () => {
    for (const roadM of [9.5, 13, 20]) {
      const at = site(roadM);
      const pose = (seed: number) => roadblockSlots(at, CAR, usual, tuning, createRng(seed))!;
      const shapes = new Set<string>();
      const kerbs = { left: 0, right: 0 };
      for (let seed = 0; seed < 40; seed++) {
        const slots = pose(seed);
        shapes.add(JSON.stringify(slots));
        const across = slots.flatMap((s) => box(s, at).map((p) => p[0]));
        if (Math.min(...across) > -roadM / 2 + usual) kerbs.left++;
        if (Math.max(...across) < roadM / 2 - usual) kerbs.right++;
      }
      expect(shapes.size).toBeGreaterThan(30);
      expect(Math.min(kerbs.left, kerbs.right)).toBeGreaterThan(3);
      expect(pose(7)).toEqual(pose(7));
    }
  });
});

describe('police numbers by difficulty', () => {
  test('a difficulty changes only the numbers it gives; one the file does not know plays by the rest', () => {
    const pro = policeTuningFor('professional');
    expect(pro.chase.speedMs).toBe(POLICE_TUNING.tiers.professional.chase!.speedMs!);
    expect(pro.chase.ramRangeM).toBe(POLICE_TUNING.chase.ramRangeM);
    expect(policeTuningFor('some-new-one').chase).toEqual(POLICE_TUNING.chase);
  });

  test('amateur forgives more than professional', () => {
    const [easy, hard] = [policeTuningFor('amateur'), policeTuningFor('professional')];
    const sum = (n: readonly number[]) => n.reduce((a, b) => a + b, 0);
    expect(easy.notice.rangeM).toBeLessThan(hard.notice.rangeM);
    expect(easy.notice.overLimitMs).toBeGreaterThan(hard.notice.overLimitMs);
    expect(easy.notice.offRoadMs).toBeGreaterThan(hard.notice.offRoadMs);
    expect(sum(easy.lose.hiddenSec)).toBeLessThan(sum(hard.lose.hiddenSec));
    expect(sum(easy.dispatch.cars)).toBeLessThan(sum(hard.dispatch.cars));
    expect(easy.roadblock.againSec).toBeGreaterThan(hard.roadblock.againSec);
    expect(easy.team.squeezeAgainSec).toBeGreaterThan(hard.team.squeezeAgainSec);
    expect(easy.nudge.againSec).toBeGreaterThan(hard.nudge.againSec);
    expect(easy.catchUp.againSec).toBeGreaterThan(hard.catchUp.againSec);
  });
});
