import { describe, expect, test } from 'bun:test';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { readFileSync } from 'node:fs';
import {
  addMission,
  LevelDoc,
  moveEntityTo,
  moveRoad,
  removeMission,
  setLevelField,
  setMissionField,
  setPopulationField,
  shiftMission,
} from '../src/editor/levelEdits';
import { addCheckpoint, appendRouteCheckpoint, clearCheckpoints, removeCheckpoint, removeCheckpointByMarker, shiftCheckpoint } from '../src/editor/routeEdits';
import { bundledLevelFile, openLevelData, openLevelText } from '../src/editor/levelSource';
import { missionRoute } from '../src/editor/planDraw';
import { errorTarget, levelWarnings } from '../src/editor/levelWarnings';
import { levelFields, missionFields, populationFields } from '../src/editor/schemaFields';
import { starterValue } from '../src/editor/SchemaForm';

const midtown = () => bundledLevelFile('midtown-classic')!.data as LevelDoc;
const ok = (r: { ok: boolean }) => {
  if (!r.ok) throw new Error((r as { error?: string }).error);
  return (r as unknown as { doc: LevelDoc }).doc;
};
const opened = (d: LevelDoc) => openLevelData(d, 'edited.json');
const warnings = (d: LevelDoc) => levelWarnings(d, GAME_CONTENT, opened(d).bake!);

describe('mission edits', () => {
  test('a new mission starts at the first marker and validates', () => {
    const doc = ok(addMission(midtown()));
    const m = doc.missions!.at(-1)!;
    expect(m).toMatchObject({ id: 'mission', title: 'New mission', kind: 'checkpoint', checkpoints: [] });
    expect(m.start).toBe(midtown().entities!.find((e) => e.kind === 'marker')!.id);
    expect(opened(doc).errors).toEqual([]);
    // …but a checkpoint race with no checkpoints is flagged.
    expect(warnings(doc).map((w) => w.message)).toEqual(['checkpoint mission "mission" has no checkpoints']);
    expect(ok(addMission(doc)).missions!.at(-1)!.id).toBe('mission-2');
  });

  test('checkpoints: add, refuse a repeat, reorder, remove', () => {
    let doc = ok(addMission(midtown()));
    const i = doc.missions!.length - 1;
    const markers = doc.entities!.filter((e) => e.kind === 'marker').map((e) => e.id!);
    doc = ok(addCheckpoint(doc, { mission: i }, markers[1]));
    doc = ok(addCheckpoint(doc, { mission: i }, markers[2]));
    expect(addCheckpoint(doc, { mission: i }, markers[2]).ok).toBe(false);
    doc = ok(shiftCheckpoint(doc, { mission: i }, 1, -1));
    expect(doc.missions![i].checkpoints).toEqual([markers[2], markers[1]]);
    expect(ok(shiftCheckpoint(doc, { mission: i }, 0, -1))).toBe(doc); // already first
    doc = ok(removeCheckpoint(doc, { mission: i }, 0));
    expect(doc.missions![i].checkpoints).toEqual([markers[1]]);
    expect(opened(doc).errors).toEqual([]);
    expect(warnings(doc)).toEqual([]);
  });

  test('reorder and delete missions; fields set and unset', () => {
    const doc = midtown();
    const ids = doc.missions!.map((m) => m.id);
    expect(ok(shiftMission(doc, 1, -1)).missions!.map((m) => m.id)).toEqual([ids[1], ids[0], ...ids.slice(2)]);
    expect(ok(removeMission(doc, 0)).missions!.map((m) => m.id)).toEqual(ids.slice(1));
    const titled = ok(setMissionField(doc, 0, 'title', 'Harbor Dash'));
    expect(titled.missions![0].title).toBe('Harbor Dash');
    expect(ok(setMissionField(doc, 0, 'subtitle', undefined)).missions![0]).not.toHaveProperty('subtitle');
    // A bad start shows up in validation, pointing at the mission.
    const bad = ok(setMissionField(doc, 0, 'start', 'nowhere'));
    const err = opened(bad).errors[0];
    expect(err).toBe('edited.json: missions[0].start: no marker "nowhere"');
    expect(errorTarget(err)).toEqual({ mission: 0 });
  });

  test('population and level fields', () => {
    const doc = ok(setPopulationField(midtown(), 'police', { count: 5, prefab: 'police_interceptor' }));
    expect(doc.population!.police).toEqual({ count: 5, prefab: 'police_interceptor' });
    const errs = opened(ok(setPopulationField(midtown(), 'police', { count: 5, prefab: 'traffic_bison_tan' }))).errors;
    expect(errs[0]).toMatch(/population\.police\.prefab: vehicle "traffic_bison_tan" lacks the "police" role/);
    expect(ok(setLevelField(midtown(), 'name', 'Uptown')).name).toBe('Uptown');
    expect(setLevelField(midtown(), 'roads', {}).ok).toBe(false);
  });
});

describe('warnings', () => {
  test('Midtown as shipped has none', () => {
    expect(warnings(midtown())).toEqual([]);
  });

  test('a building left on a moved road, and something off the map', () => {
    let doc = ok(moveRoad(midtown(), 'avenue', 0, -185)); // into the buildings at x ≈ -181
    const w = warnings(doc);
    expect(w.length).toBeGreaterThan(0);
    expect(w[0].message).toMatch(/^building .* stands on the avenue at x = -185$/);
    expect(w[0].entity).toBeDefined();
    const b = doc.entities!.findIndex((e) => e.kind === 'prop');
    doc = ok(moveEntityTo(midtown(), b, 400, 0));
    expect(warnings(doc).find((x) => x.entity === b)?.message).toMatch(/is off the map \(±320 m\)$/);
  });

  test('a mission starting inside a building', () => {
    const doc = midtown();
    const b = doc.entities!.find((e) => e.kind === 'building') as { at: number[] };
    const start = doc.missions![0].start;
    const m = doc.entities!.findIndex((e) => e.kind === 'marker' && e.id === start);
    const moved = ok(moveEntityTo(doc, m, b.at[0], b.at[2]));
    expect(warnings(moved).map((w) => w.message)).toContain(`mission "${doc.missions![0].id}" starts inside building ${(b as unknown as { prefab: string }).prefab} (entities[${doc.entities!.indexOf(b as never)}])`);
  });

  test('error targets', () => {
    expect(errorTarget('x.json: entities[12].prefab: no structure "a"')).toEqual({ entity: 12 });
    expect(errorTarget('x.json: name: too long')).toEqual({});
  });
});

describe('schema forms', () => {
  test('missions, population and level fields come from the schema', () => {
    expect(missionFields().map((f) => f.key)).toEqual(['id', 'title', 'subtitle', 'kind', 'start', 'checkpoints', 'order', 'timeLimitSec', 'laps', 'rivals', 'carClass', 'targetSmashCount', 'fragility', 'copCount', 'escapeSec', 'police', 'policeShift', 'arrest', 'slalom', 'timeBonus', 'pits', 'traffic', 'smallGoals', 'targetScore', 'tail', 'steps']);
    expect(missionFields().find((f) => f.key === 'timeLimitSec')).toMatchObject({ type: 'union', variants: ['number', 'record'] });
    const pop = populationFields();
    expect(pop.map((f) => f.key)).toEqual(['traffic', 'police', 'rivals', 'pedestrians']);
    expect(pop.find((f) => f.key === 'police')!.fields!.map((f) => f.key)).toEqual(['count', 'prefab']);
    // `signals` has a panel of its own (the Lights tool), so it is not in the form.
    expect(levelFields().map((f) => f.key)).toEqual(['id', 'name', 'theme', 'seed', 'attribution', 'hidden', 'revision', 'bounds', 'farLights']);
  });

  test('a new optional object starts with its required fields', () => {
    const police = populationFields().find((f) => f.key === 'police')!;
    expect(starterValue(police)).toEqual({ count: 0, prefab: '' });
  });
});

describe('map route checkpoint tool helpers', () => {
  test('appendRouteCheckpoint snaps elevation, auto-orients along the route, stores custom radius, and removes cleanly', () => {
    let doc = ok(addMission(midtown()));
    const i = doc.missions!.length - 1;
    // Start marker position
    const startId = doc.missions![i].start;
    const startE = doc.entities!.find((e) => e.kind === 'marker' && e.id === startId) as { at: number[] };
    const sx = startE.at[0];
    const sz = startE.at[2];
    // Place checkpoint 60 m due east (+x) at y = 7 m (overpass height) with 22 m gate radius
    doc = ok(appendRouteCheckpoint(doc, GAME_CONTENT, { mission: i }, { x: sx + 60, z: sz, y: 7, radius: 22, autoOrient: true }));
    const cpId = doc.missions![i].checkpoints![0];
    const cpMarker = doc.entities!.find((e) => e.kind === 'marker' && e.id === cpId) as { at: number[]; yawRad?: number; radius?: number };
    expect(cpMarker.at).toEqual([sx + 60, 7, sz]);
    expect(cpMarker.radius).toBe(22);
    // A car at yaw h drives toward (-sin h, -cos h), so +x is -PI/2
    expect(cpMarker.yawRad).toBeCloseTo(-Math.PI / 2, 3);
    const route = missionRoute(opened(doc).level!, doc.missions![i].id);
    expect(route.checkpoints[0]).toMatchObject({ id: cpId, x: sx + 60, z: sz, y: 7, radius: 22 });
    // Right-click remove by marker id, and clearCheckpoints
    doc = ok(removeCheckpointByMarker(doc, { mission: i }, cpId));
    expect(doc.missions![i].checkpoints).toEqual([]);
    doc = ok(appendRouteCheckpoint(doc, GAME_CONTENT, { mission: i }, { x: sx + 30, z: sz - 40 }));
    expect(doc.missions![i].checkpoints!.length).toBe(1);
    doc = ok(clearCheckpoints(doc, { mission: i }));
    expect(doc.missions![i].checkpoints).toEqual([]);
  });

  test('shipped cities have zero road-crossing clearance warnings (< 4.5 m)', () => {
    for (const id of ['midtown', 'chicago', 'midtown-classic']) {
      const f = bundledLevelFile(id)!;
      const o = openLevelData(f.data, f.source);
      expect(o.errors).toEqual([]);
      const crossings = levelWarnings(f.data as LevelDoc, o.catalog, o.bake!).filter((w) => w.message.includes('road crossing'));
      expect(crossings).toEqual([]);
    }
    const oldPack = openLevelText(readFileSync('content/packs/old-midtown/level.json', 'utf8'), 'packs/old-midtown/level.json');
    expect(oldPack.errors).toEqual([]);
    const packCrossings = levelWarnings(oldPack.level as unknown as LevelDoc, oldPack.catalog, oldPack.bake!).filter((w) => w.message.includes('road crossing'));
    expect(packCrossings).toEqual([]);
  }, 20000);
});
