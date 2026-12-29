import { describe, expect, test } from 'bun:test';
import { formatContentJson } from '@metro/content';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { missionsFromLevel } from '@metro/sim/game/missions';
import { raceCourse } from '@metro/sim/game/raceGates';
import { readFileSync } from 'node:fs';
import { describeEdit } from '../src/editor/editNames';
import { entityOutlines } from '../src/editor/entityPick';
import { duplicateEntities, entitiesInBox, groupCentre, moveEntities, removeEntities, turnEntities } from '../src/editor/groupEdits';
import { addMission, EditResult, LevelDoc, moveEntityTo, rotateEntityTo, setEntityField, waypointYawFromTo } from '../src/editor/levelEdits';
import { bundledLevelFile } from '../src/editor/levelSource';
import { BAR_H, BAR_W, placeBar } from '../src/editor/SelectionBar';

const ok = (r: EditResult): LevelDoc => {
  if (!r.ok) throw new Error(r.error);
  return r.doc;
};
const midtown = () => structuredClone(bundledLevelFile('midtown')!.data) as LevelDoc;
type Placed = { at: [number, number, number]; yawRad?: number };

/** Two buildings 20 m apart and a park, on an otherwise real level. */
const small = (): LevelDoc => ({
  ...midtown(),
  missions: [],
  entities: [
    { kind: 'building', prefab: 'brick_block', at: [0, 0, 0] },
    { kind: 'building', prefab: 'glass_tower', at: [20, 0, 0], yawRad: 0.5 },
    { kind: 'ground', surface: 'grass', rect: [100, 100, 140, 160] },
    { kind: 'marker', id: 'm', at: [5, 0, 5] },
  ],
});

describe('editing several things at once', () => {
  test('they move by the same whole metres, and nothing else changes', () => {
    const doc = small();
    const next = ok(moveEntities(doc, [0, 1, 2], 7.4, -3));
    expect((next.entities![0] as Placed).at).toEqual([7, 0, -3]);
    expect((next.entities![1] as Placed).at).toEqual([27, 0, -3]);
    expect((next.entities![2] as { rect: number[] }).rect).toEqual([107, 97, 147, 157]);
    expect(next.entities![3]).toBe(doc.entities![3]);
    expect(moveEntities(doc, [0, 1], 0.2, -0.3)).toEqual({ ok: true, doc });
  });

  test('they turn round their middle, to the left on the plan', () => {
    const doc = small();
    const next = ok(turnEntities(doc, [0, 1], Math.PI / 2));
    // From side by side to one above the other: the right one goes up (-z).
    expect((next.entities![0] as Placed).at).toEqual([10, 0, 10]);
    expect((next.entities![1] as Placed).at).toEqual([10, 0, -10]);
    expect((next.entities![1] as Placed).yawRad).toBeCloseTo(0.5 + Math.PI / 2, 3);
    expect(groupCentre(next, [0, 1])).toEqual({ x: 10, z: 0 });
    expect(turnEntities(doc, [0, 2], 1).ok).toBe(false);
  });

  test('one thing turns where it stands', () => {
    const doc = ok(moveEntityTo(small(), 1, 33, 44));
    expect((ok(turnEntities(doc, [1], 0.1)).entities![1] as Placed).at).toEqual([33, 0, 44]);
  });

  test('copies come last, and delete is all or nothing', () => {
    const doc = small();
    const copied = ok(duplicateEntities(doc, [0, 3]));
    expect(copied.entities!.length).toBe(6);
    expect(copied.entities![5].id).toBe('m-2');
    expect(ok(removeEntities(copied, [4, 5])).entities).toEqual(doc.entities);
    const used = ok(addMission(doc));
    const start = used.entities!.findIndex((e) => e.id === used.missions![0].start);
    expect(removeEntities(used, [0, start]).ok).toBe(false);
  });

  test('a box takes what has its middle in it, whichever way it is drawn', () => {
    const outlines = entityOutlines(small(), GAME_CONTENT);
    expect(entitiesInBox(outlines, { x: 30, z: 10 }, { x: 10, z: -10 })).toEqual([1]);
    expect(entitiesInBox(outlines, { x: -5, z: -5 }, { x: 125, z: 135 })).toEqual([0, 1, 2, 3]);
  });
});

describe('the Undo button', () => {
  test('says what it undoes', () => {
    const doc = small();
    const says = (after: LevelDoc) => describeEdit(doc, after, GAME_CONTENT);
    expect(says(ok(moveEntities(doc, [0], 5, 0)))).toBe('move Brick block');
    expect(says(ok(moveEntities(doc, [0, 1], 5, 0)))).toBe('move 2 things');
    expect(says(ok(turnEntities(doc, [0, 1], 1)))).toBe('turn 2 things');
    expect(says(ok(removeEntities(doc, [1])))).toBe('delete Glass tower');
    expect(says(ok(duplicateEntities(doc, [3])))).toBe('add m-2');
    expect(says(ok(setEntityField(doc, 0, 'size', [10, 10, 10])))).toBe('change Brick block');
    expect(says({ ...doc, name: 'x' })).toBe('change level');
    expect(says({ ...doc, roads: { ...doc.roads, paths: doc.roads.paths!.slice(1) } })).toBe('delete road');
  });
});

describe('the buttons by the selection', () => {
  test('stay whole and in view, and go once the selection is out of view', () => {
    const w = 960;
    const h = 700;
    for (const above of [false, true]) {
      for (let x = -50; x <= w + 20; x += 45) {
        for (let y = -50; y <= h + 20; y += 45) {
          const at = placeBar({ x0: x, y0: y, x1: x + 40, y1: y + 40 }, w, h, above);
          if (x + 40 < 0 || y + 40 < 0 || x > w || y > h) expect(at).toBeNull();
          else {
            expect(at!.x).toBeGreaterThanOrEqual(0);
            expect(at!.y).toBeGreaterThanOrEqual(0);
            expect(at!.x + BAR_W).toBeLessThanOrEqual(w);
            expect(at!.y + BAR_H).toBeLessThanOrEqual(h);
          }
        }
      }
    }
  });
});

describe('which way things face', () => {
  test('a start turned along its road in the editor starts the race along it', () => {
    let told = 0;
    for (const id of ['midtown', 'chicago']) {
      const level = getLevel(id);
      const { roadGraph } = bakeLevel(level, GAME_CONTENT);
      for (const m of missionsFromLevel(level)) {
        // Facing straight up or down the map reads the same mirrored, so only the others tell.
        if (m.checkpoints.length === 0 || Math.abs(Math.sin(m.spawn.yawRad)) < 0.2) continue;
        told++;
        const [a, ...road] = raceCourse(m, roadGraph).legs[0].points;
        const b = road.find((p) => Math.hypot(p.x - a.x, p.z - a.z) > 15) ?? road[road.length - 1];
        const off = waypointYawFromTo(a.x, a.z, b.x, b.z) - m.spawn.yawRad;
        expect(Math.cos(off)).toBeGreaterThan(0.8);
      }
    }
    expect(told).toBeGreaterThan(10);
  }, 30_000);
});

describe('saving', () => {
  test('writes a level that was only opened exactly as it was, and a change only where it is', () => {
    for (const id of ['midtown', 'chicago', 'midtown-classic']) {
      const text = readFileSync(`content/levels/${id}/level.json`, 'utf8').replace(/\r\n/g, '\n');
      const doc = JSON.parse(text) as LevelDoc;
      expect(formatContentJson(doc) === text).toBe(true);
      const i = doc.entities!.findIndex((e) => e.kind === 'building');
      const there = ok(moveEntities(doc, [i], 1, 0));
      const lines = formatContentJson(there).split('\n');
      const was = text.split('\n');
      // One stretch differs: that building (a shorter one may fit on a single line).
      const from = lines.findIndex((l, k) => l !== was[k]);
      let same = 0;
      while (lines[lines.length - 1 - same] === was[was.length - 1 - same]) same++;
      expect(from).toBeGreaterThan(0);
      expect(was.length - same - from).toBeLessThanOrEqual(24);
      expect(rotateEntityTo(doc, i, (doc.entities![i] as Placed).yawRad ?? 0)).toEqual({ ok: true, doc });
    }
  });
});
