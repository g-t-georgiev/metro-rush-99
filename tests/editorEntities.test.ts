import { describe, expect, test } from 'bun:test';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { entityOutlines, pickEntity } from '../src/editor/entityPick';
import { entityFields } from '../src/editor/schemaFields';
import {
  duplicateEntity,
  freeId,
  LevelDoc,
  moveEntityTo,
  placeEntity,
  removeEntity,
  rotateEntityTo,
  setEntityField,
} from '../src/editor/levelEdits';
import { bundledLevelFile, openLevelData } from '../src/editor/levelSource';

const midtown = () => bundledLevelFile('midtown-classic')!.data as LevelDoc;
const ok = (r: { ok: boolean }) => {
  if (!r.ok) throw new Error((r as { error?: string }).error);
  return (r as unknown as { doc: LevelDoc }).doc;
};
const ents = (d: LevelDoc) => d.entities as Array<Record<string, unknown> & { kind: string }>;
const indexOf = (d: LevelDoc, f: (e: Record<string, unknown> & { kind: string }) => boolean) => ents(d).findIndex(f);
const valid = (d: LevelDoc) => expect(openLevelData(d, 'edited.json').errors).toEqual([]);

describe('entity edits', () => {
  test('move snaps to 1 m and keeps y; rects keep their size; transit takes its pillars', () => {
    const doc = midtown();
    const b = indexOf(doc, (e) => e.kind === 'building');
    const moved = ok(moveEntityTo(doc, b, 10.4, -20.6));
    expect(ents(moved)[b].at).toEqual([10, 0, -21]);
    const g = indexOf(doc, (e) => e.kind === 'ground');
    const [x0, z0, x1, z1] = ents(doc)[g].rect as number[];
    expect(ents(ok(moveEntityTo(doc, g, x0 + 5, z0 - 5)))[g].rect).toEqual([x0 + 5, z0 - 5, x1 + 5, z1 - 5]);
    const t = indexOf(doc, (e) => e.kind === 'transit');
    const tm = ents(ok(moveEntityTo(doc, t, (ents(doc)[t].rect as number[])[0] + 2, (ents(doc)[t].rect as number[])[1])))[t];
    expect((tm.pillars as number[][]).map((p) => p[0])).toEqual((ents(doc)[t].pillars as number[][]).map((p) => p[0] + 2));
    expect(moveEntityTo(doc, b, (ents(doc)[b].at as number[])[0], (ents(doc)[b].at as number[])[2])).toEqual({ ok: true, doc });
    valid(moved);
  });

  test('rotate wraps and rounds; only things with a facing turn', () => {
    const doc = midtown();
    const b = indexOf(doc, (e) => e.kind === 'building');
    expect(ents(ok(rotateEntityTo(doc, b, Math.PI * 2 + 0.5)))[b].yawRad).toBe(0.5);
    const g = indexOf(doc, (e) => e.kind === 'ground');
    expect(rotateEntityTo(doc, g, 1).ok).toBe(false);
  });

  test('delete refuses a marker a mission uses; duplicate gets a fresh id and an offset', () => {
    const doc = midtown();
    const start = doc.missions![0].start;
    const m = indexOf(doc, (e) => e.kind === 'marker' && e.id === start);
    expect(removeEntity(doc, m)).toEqual({ ok: false, error: `marker "${start}" is used by "${doc.missions![0].id}"${doc.missions!.slice(1).filter((x) => x.start === start || x.checkpoints?.includes(start)).map((x) => `, "${x.id}"`).join('')}` });
    const b = indexOf(doc, (e) => e.kind === 'building');
    expect(ents(ok(removeEntity(doc, b))).length).toBe(ents(doc).length - 1);
    const dup = ok(duplicateEntity(doc, m));
    const copy = ents(dup).at(-1)!;
    expect(copy.id).toBe(`${start}-2`);
    expect(copy.at).toEqual([(ents(doc)[m].at as number[])[0] + 10, (ents(doc)[m].at as number[])[1], (ents(doc)[m].at as number[])[2] + 10]);
    valid(dup);
  });

  test('place a prefab (kind from the prefab) or a marker with a free id', () => {
    const doc = midtown();
    const crate = ents(ok(placeEntity(doc, GAME_CONTENT, 'crate', 3.2, 4.7))).at(-1);
    expect(crate).toEqual({ kind: 'prop', prefab: 'crate', at: [3, 0, 5] });
    const marker = ents(ok(placeEntity(doc, GAME_CONTENT, null, 0, 0))).at(-1);
    expect(marker).toEqual({ kind: 'marker', id: freeId(doc, 'marker'), at: [0, 0, 0] });
    expect(placeEntity(doc, GAME_CONTENT, 'nope', 0, 0).ok).toBe(false);
    valid(ok(placeEntity(doc, GAME_CONTENT, 'crate', 3, 5)));
  });

  test('set and remove fields; renaming a marker renames it in missions', () => {
    const doc = midtown();
    const b = indexOf(doc, (e) => e.kind === 'building');
    expect(ents(ok(setEntityField(doc, b, 'size', undefined)))[b].size).toBeUndefined();
    const start = doc.missions![0].start;
    const m = indexOf(doc, (e) => e.kind === 'marker' && e.id === start);
    const renamed = ok(setEntityField(doc, m, 'id', 'new-start'));
    expect(renamed.missions![0].start).toBe('new-start');
    valid(renamed);
    expect(setEntityField(doc, b, 'kind', 'prop').ok).toBe(false);
    // A bad value goes in, and validation names it.
    const bad = ok(setEntityField(doc, b, 'prefab', 'missing_tower'));
    expect(openLevelData(bad, 'x.json').errors).toEqual([`x.json: entities[${b}].prefab: no structure "missing_tower"`]);
  });
});

describe('picking', () => {
  const doc = midtown();
  const outlines = entityOutlines(doc, GAME_CONTENT);

  test('a building is picked inside its footprint, the ground around it outside', () => {
    const b = indexOf(doc, (e) => e.kind === 'building');
    const [x, , z] = ents(doc)[b].at as number[];
    expect(pickEntity(outlines, x, z, 2)).toBe(b);
    const g = indexOf(doc, (e) => e.kind === 'ground');
    const [x0, z0] = ents(doc)[g].rect as number[];
    expect(pickEntity(outlines, x0 + 1, z0 + 1, 2)).toBe(g);
  });

  test('markers win over what they stand on; they stay pickable when zoomed out', () => {
    const m = indexOf(doc, (e) => e.kind === 'marker');
    const [x, , z] = ents(doc)[m].at as number[];
    expect(pickEntity(outlines, x, z, 2)).toBe(m);
    expect(pickEntity(outlines, x + 8, z, 0.5)).toBe(m); // 4 px away at 0.5 px/m
  });

  test('rotated footprints pick in their own frame', () => {
    const d: LevelDoc = { ...doc, entities: [{ kind: 'building', prefab: 'brick_block', at: [0, 0, 0], size: [40, 10, 4], yawRad: Math.PI / 2 }] };
    const o = entityOutlines(d, GAME_CONTENT);
    expect(pickEntity(o, 0, 15, 10)).toBe(0); // long side now runs along z
    expect(pickEntity(o, 15, 0, 10)).toBeNull();
  });
});

describe('inspector schema', () => {
  test('fields come from the level schema, with types, enums and optionality', () => {
    const building = entityFields('building');
    expect(building.map((f) => f.key)).toEqual(['prefab', 'id', 'at', 'yawRad', 'size', 'repeat', 'onlyIn']);
    expect(building.find((f) => f.key === 'at')).toMatchObject({ type: 'tuple', items: ['number', 'number', 'number'], optional: false });
    expect(building.find((f) => f.key === 'yawRad')).toMatchObject({ type: 'number', optional: true, defaultValue: 0 });
    expect(building.find((f) => f.key === 'onlyIn')?.choices).toContain('circuit');
    expect(entityFields('ground').find((f) => f.key === 'surface')?.choices).toEqual(['sidewalk', 'plaza', 'grass']);
    expect(entityFields('marker').find((f) => f.key === 'id')?.optional).toBe(false);
    expect(entityFields('ramp').length).toBe(building.length);
    expect(entityFields('nope')).toEqual([]);
  });
});
