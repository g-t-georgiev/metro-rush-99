import { describe, expect, test } from 'bun:test';
import { missionsFromLevel } from '@metro/sim/game/missions';
import { advanceGates, newGateProgress, raceCourse } from '@metro/sim/game/raceGates';
import { describeEdit } from '../src/editor/editNames';
import { gateHandles, gateMission, gateWith, missionGates, resetGate, turnGate, widenGate } from '../src/editor/gateEdits';
import type { EditResult, LevelDoc } from '../src/editor/levelEdits';
import { bundledLevelFile, openLevelData } from '../src/editor/levelSource';

const ok = (r: EditResult): LevelDoc => {
  if (!r.ok) throw new Error(r.error);
  return r.doc;
};
const doc = structuredClone(bundledLevelFile('midtown')!.data) as LevelDoc;
const open = (d: LevelDoc) => {
  const o = openLevelData(d, 'levels/midtown/level.json');
  expect(o.errors).toEqual([]);
  return { level: o.level!, bake: o.bake!, catalog: o.catalog };
};
const CIRCUIT = 'circuit-downtown-gp';
const at = open(doc);
const shown = missionGates(at.level, at.bake, CIRCUIT);
const index = doc.entities!.findIndex((e) => e.id === shown[1].id);
const marker = (d: LevelDoc) => d.entities![index] as Extract<NonNullable<LevelDoc['entities']>[number], { kind: 'marker' }>;

describe('race gates on the plan', () => {
  test('are the ones the game races, for every mission of both cities', () => {
    for (const id of ['midtown', 'chicago']) {
      const o = openLevelData(bundledLevelFile(id)!.data, `levels/${id}/level.json`);
      for (const m of missionsFromLevel(o.level!)) {
        const plan = missionGates(o.level!, o.bake!, m.id);
        // Each step of a mission of several has a course of its own.
        const game = (m.stages ?? [m]).flatMap((run) => raceCourse(run, o.bake!.roadGraph).gates);
        expect(plan.map((g) => [g.x, g.z, g.nx, g.nz, g.halfM])).toEqual(game.map((g) => [g.x, g.z, g.nx, g.nz, g.reachM + g.radius]));
      }
    }
  }, 20_000);

  test('turn to face where the arrow is dragged, in the drag and in the game', () => {
    const g = shown[1];
    const next = ok(turnGate(doc, index, g.x + 50, g.z));
    expect(gateWith(g, marker(next)).nx).toBeCloseTo(1, 3);
    const o = open(next);
    const raced = missionGates(o.level, o.bake, CIRCUIT)[1];
    expect(raced.nx).toBeCloseTo(1, 3);
    expect(raced.halfM).toBe(g.halfM);
    expect(describeEdit(doc, next, at.catalog)).toStartWith('change gate ');

    // A car driving the way of the arrow passes it; one coming back does not.
    const course = raceCourse(missionsFromLevel(o.level).find((m) => m.id === CIRCUIT)!, o.bake.roadGraph);
    const passes = (from: number, to: number) => {
      const p = { ...newGateProgress(), checkpointIndex: 1 };
      advanceGates(course, p, g.x + from, g.z, g.x + to, g.z, 0, 1);
      return p.checkpointIndex === 2;
    };
    expect(passes(-40, 40)).toBe(true);
    expect(passes(40, -40)).toBe(false);
  });

  test('reach as far as an end is dragged, never less than the ring that always counts', () => {
    const g = shown[1];
    const [end] = gateHandles(g, 10).ends;
    const out = { x: g.x + ((end.x - g.x) / g.halfM) * 40, z: g.z + ((end.z - g.z) / g.halfM) * 40 };
    const wide = ok(widenGate(doc, index, g, out.x, out.z));
    expect(marker(wide).gate).toEqual({ widthM: 80 });
    const o = open(wide);
    expect(missionGates(o.level, o.bake, CIRCUIT)[1].halfM).toBeCloseTo(40, 5);
    expect(marker(ok(widenGate(doc, index, g, g.x, g.z))).gate!.widthM).toBe(Math.round(g.radius * 2));
  });

  test('fit the road again, keeping a gate that counts any way', () => {
    const turned = ok(turnGate(doc, index, 0, 0));
    expect(ok(resetGate(turned, index)).entities![index]).toEqual(doc.entities![index]);
    const any: LevelDoc = { ...doc, entities: doc.entities!.map((e, i) => (i === index ? { ...marker(doc), gate: { anyWay: true, widthM: 60 } } : e)) };
    expect(marker(ok(resetGate(any, index))).gate).toEqual({ anyWay: true });
  });

  test('belong to the mission shown, else to the first through that checkpoint', () => {
    const users = doc.missions!.filter((m) => m.checkpoints?.includes(shown[1].id)).map((m) => m.id);
    expect(gateMission(doc, shown[1].id, CIRCUIT)).toBe(CIRCUIT);
    expect(gateMission(doc, shown[1].id, null)).toBe(users[0]);
    expect(gateMission(doc, 'nowhere', null)).toBeNull();
  });
});
