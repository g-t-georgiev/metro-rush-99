import { describe, expect, test } from 'bun:test';
import { CONTENT_FILES } from '@metro/sim/game/content/contentFiles.generated';
import { openBundledLevel, openLevelData, openLevelText } from '../src/editor/levelSource';
import { missionRoute } from '../src/editor/planDraw';
import { fitView, gridStep, MAX_PX_PER_M, panBy, screenToWorld, visibleBounds, worldToScreen, zoomAt } from '../src/editor/viewport';
import { bakeMidtown, MIDTOWN_LEVEL } from './midtown';

const midtownFile = CONTENT_FILES.find((f) => f.source.endsWith('midtown/level.json'))!;
const clone = () => JSON.parse(JSON.stringify(midtownFile.data)) as Record<string, unknown> & { entities: Array<Record<string, unknown>> };

describe('editor viewport', () => {
  const view = { cx: 10, cz: -20, pxPerM: 2, width: 800, height: 600 };

  test('world and screen round-trip; the centre sits mid-canvas', () => {
    expect(worldToScreen(view, 10, -20)).toEqual({ x: 400, y: 300 });
    const p = worldToScreen(view, 37.5, 12);
    const w = screenToWorld(view, p.x, p.y);
    expect(w.x).toBeCloseTo(37.5, 9);
    expect(w.z).toBeCloseTo(12, 9);
  });

  test('zooming keeps the point under the cursor fixed and clamps', () => {
    const before = screenToWorld(view, 120, 90);
    const z = zoomAt(view, 120, 90, 3);
    expect(z.pxPerM).toBe(6);
    const after = screenToWorld(z, 120, 90);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.z).toBeCloseTo(before.z, 9);
    expect(zoomAt(view, 0, 0, 1e6).pxPerM).toBe(MAX_PX_PER_M);
  });

  test('panning moves the world with the pointer', () => {
    const p = panBy(view, 40, -20);
    expect(worldToScreen(p, 10, -20)).toEqual({ x: 440, y: 280 });
  });

  test('fit shows the whole level inside the padding', () => {
    const v = fitView(1000, 500, { minX: -500, maxX: 500, minZ: -500, maxZ: 500 }, 25);
    expect(v.pxPerM).toBe(0.45);
    const b = visibleBounds(v);
    expect(b.minZ).toBeLessThanOrEqual(-500);
    expect(b.maxZ).toBeGreaterThanOrEqual(500);
  });

  test('grid steps are round and at least the minimum spacing apart', () => {
    expect(gridStep(1, 48)).toBe(50);
    expect(gridStep(0.1, 48)).toBe(500);
    expect(gridStep(10, 48)).toBe(5);
    expect(gridStep(3, 48)).toBe(20);
  });
});

describe('editor level loading', () => {
  test('a bundled level opens clean and bakes as the game does', () => {
    const opened = openBundledLevel('midtown-classic');
    expect(opened.errors).toEqual([]);
    expect(opened.level?.id).toBe(MIDTOWN_LEVEL.id);
    expect(opened.bake?.pieces.length).toBe(bakeMidtown().pieces.length);
    expect(opened.bake?.roadGraph.nodes.length).toBe(bakeMidtown().roadGraph.nodes.length);
  });

  test('a file replaces the bundled level with the same id', () => {
    const data = clone();
    data.name = 'Midtown (edited)';
    const opened = openLevelText(JSON.stringify(data), 'my-midtown.json');
    expect(opened.errors).toEqual([]);
    expect(opened.level?.name).toBe('Midtown (edited)');
  });

  test('invalid JSON, a wrong format and an unknown bundled id are reported', () => {
    expect(openLevelText('{ nope', 'x.json').errors[0]).toMatch(/^x\.json: \(root\): invalid JSON/);
    expect(openLevelData({ format: 'metro-rush/theme' }, 't.json').errors).toEqual([
      't.json: format: expected "metro-rush/level", got "metro-rush/theme"',
    ]);
    expect(openBundledLevel('atlantis').errors).toEqual(['levels/atlantis: no bundled level "atlantis"']);
  });

  test('schema and reference problems name the file and field, and there is no bake', () => {
    const data = clone();
    const i = data.entities.findIndex((e) => 'prefab' in e);
    data.entities[i] = { ...data.entities[i], prefab: 'no_such_tower' };
    const opened = openLevelData(data, 'broken.json');
    expect(opened.errors).toEqual([`broken.json: entities[${i}].prefab: no structure "no_such_tower"`]);
    expect(opened.bake).toBeNull();

    const bad = clone();
    bad.bounds = { halfExtent: -5 };
    const schema = openLevelData(bad, 'bad.json');
    expect(schema.level).toBeNull();
    expect(schema.bake).toBeNull();
    expect(schema.errors.length).toBeGreaterThan(0);
    expect(schema.errors.every((e) => e.startsWith('bad.json: '))).toBe(true);
  });
});

describe('editor plan', () => {
  test('a mission route runs from its start marker through its checkpoints', () => {
    const mission = MIDTOWN_LEVEL.missions[0];
    const route = missionRoute(MIDTOWN_LEVEL, mission.id);
    const marker = (id: string) => MIDTOWN_LEVEL.entities.find((e) => e.kind === 'marker' && e.id === id) as { at: number[] };
    expect(route.start).toMatchObject({ x: marker(mission.start).at[0], z: marker(mission.start).at[2] });
    expect(route.checkpoints.map((c) => c.id)).toEqual(mission.checkpoints);
    expect(missionRoute(MIDTOWN_LEVEL, 'nope')).toEqual({ start: null, checkpoints: [] });
  });
});
