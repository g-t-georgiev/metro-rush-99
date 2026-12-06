import { describe, expect, test } from 'bun:test';
import { ContentFormat } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import {
  addRoad,
  blockAt,
  blockCells,
  BLOCK_INSET_M,
  FILL_ID_PREFIX,
  LevelDoc,
  moveRoad,
  paintBlock,
  removeRoad,
  roadAt,
} from '../src/editor/levelEdits';
import { bundledLevelFile, openLevelData } from '../src/editor/levelSource';

const midtown = () => bundledLevelFile('midtown-classic')!.data as LevelDoc;
const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error((r as unknown as { error: string }).error);
  return (r as unknown as { doc: LevelDoc }).doc;
};
const valid = (doc: LevelDoc) => {
  const opened = openLevelData(doc, 'edited.json');
  expect(opened.errors).toEqual([]);
  expect(opened.bake).not.toBeNull();
  return opened;
};

describe('road tool', () => {
  test('adds a road snapped to 5 m, keeps the list sorted, and the level still bakes', () => {
    const doc = ok(addRoad(midtown(), 'street', 196.4));
    expect(doc.roads.grid!.streetsZ).toEqual([-210, -120, -30, 60, 150, 195, 240]);
    // The original document is untouched (undo keeps it).
    expect(midtown().roads.grid!.streetsZ).toEqual([-210, -120, -30, 60, 150, 240]);
    // Too close to 150 and 240? 195 is 45 from each, so it fits; 205 would not.
    expect(addRoad(midtown(), 'street', 205)).toEqual({ ok: false, error: 'too close to the street at 240 m (keep 40 m apart)' });
    valid(doc);
  });

  test('roads stay on the map; at least two of each remain', () => {
    expect(addRoad(midtown(), 'avenue', 315).ok).toBe(false);
    let doc: LevelDoc = { ...midtown(), roads: { grid: { avenuesX: [-100, 100], streetsZ: [-100, 100] } } };
    expect(removeRoad(doc, 'avenue', 0)).toEqual({ ok: false, error: 'a level needs at least two avenues' });
    doc = ok(addRoad(doc, 'avenue', 0));
    expect(ok(removeRoad(doc, 'avenue', 1)).roads.grid!.avenuesX).toEqual([-100, 100]);
  });

  test('moving re-sorts, a no-op move returns the same doc, and picking finds the nearest road', () => {
    const doc = midtown();
    expect(moveRoad(doc, 'avenue', 0, -211)).toEqual({ ok: true, doc });
    const moved = ok(moveRoad(doc, 'avenue', 0, -250));
    expect(moved.roads.grid!.avenuesX[0]).toBe(-250);
    expect(moveRoad(doc, 'avenue', 0, -100).ok).toBe(false);
    expect(roadAt(doc, 'avenue', -205, 0)).toBe(0);
    expect(roadAt(doc, 'street', 0, -205)).toBe(0);
    expect(roadAt(doc, 'avenue', -170, 0)).toBeNull();
    valid(moved);
  });
});

describe('block painter', () => {
  test('blocks sit between roads, inset to the curb, keyed by position', () => {
    const cells = blockCells(midtown());
    const first = blockAt(cells, -165, -165)!;
    expect(first).toEqual({ key: 'm197_m197', x0: -210 + BLOCK_INSET_M, z0: -210 + BLOCK_INSET_M, x1: -133, z1: -133 });
    // Outer blocks between the map edge and the first road exist too.
    expect(blockAt(cells, -280, -165)).not.toBeNull();
    expect(blockAt(cells, -210, -165)).toBeNull(); // on the road
  });

  test('buildings: replaces the block’s unnamed buildings and ground, is seeded, and bakes', () => {
    const doc = midtown();
    const cell = blockAt(blockCells(doc), -165, -165)!;
    const painted = ok(paintBlock(doc, cell, 'buildings', GAME_CONTENT));
    const inCell = (d: LevelDoc) =>
      d.entities!.filter((e) => 'at' in e && e.at.length === 3 && e.at[0] > cell.x0 && e.at[0] < cell.x1 && e.at[2] > cell.z0 && e.at[2] < cell.z1);
    const made = inCell(painted);
    expect(made.length).toBeGreaterThan(0);
    expect(made.every((e) => e.id?.startsWith(`${FILL_ID_PREFIX}${cell.key}-`))).toBe(true);
    const buildingIds = new Set(GAME_CONTENT.all(ContentFormat.Structure).filter((s) => s.kind === 'building').map((s) => s.id));
    for (const e of made) {
      expect(e.kind).toBe('building');
      expect(buildingIds.has((e as { prefab: string }).prefab)).toBe(true);
      const [w, , d] = (e as { size: number[] }).size;
      const [x, , z] = (e as { at: number[] }).at;
      expect(x - w / 2).toBeGreaterThanOrEqual(cell.x0);
      expect(x + w / 2).toBeLessThanOrEqual(cell.x1);
      expect(z - d / 2).toBeGreaterThanOrEqual(cell.z0);
      expect(z + d / 2).toBeLessThanOrEqual(cell.z1);
    }
    // The same seed gives the same block; repainting replaces rather than adds.
    expect(ok(paintBlock(doc, cell, 'buildings', GAME_CONTENT))).toEqual(painted);
    expect(ok(paintBlock(painted, cell, 'buildings', GAME_CONTENT)).entities).toEqual(painted.entities);
    // A different level seed gives a different block.
    expect(inCell(ok(paintBlock({ ...doc, seed: 7 }, cell, 'buildings', GAME_CONTENT)))).not.toEqual(made);
    // Everything outside the block is kept.
    expect(painted.entities!.length).toBe(doc.entities!.length - 3 + made.length + 1);
    valid(painted);
  });

  test('park, plaza and clear; named entities in the block stay', () => {
    const doc = midtown();
    const cells = blockCells(doc);
    // The civic plaza block has a named plaza and the named stunt deck.
    const civic = blockAt(cells, -165, 165)!;
    const cleared = ok(paintBlock(doc, civic, 'empty', GAME_CONTENT));
    expect(cleared.entities!.some((e) => e.id === 'stunt-deck')).toBe(true);
    const park = ok(paintBlock(doc, blockAt(cells, -165, -165)!, 'park', GAME_CONTENT));
    expect(park.entities!.at(-1)).toMatchObject({ kind: 'ground', surface: 'grass', id: 'fill-m197_m197-ground' });
    valid(cleared);
    valid(park);
  });

  test('a block crossed by the river builds on its wider bank only', () => {
    const doc = midtown();
    const river = doc.entities!.find((e) => e.kind === 'river') as { x: number; widthM: number };
    const cell = blockCells(doc).find((c) => c.x0 < river.x && c.x1 > river.x)!;
    const painted = paintBlock(doc, cell, 'buildings', GAME_CONTENT);
    if (!painted.ok) {
      expect(painted.error).toBe('this block is all river');
      return;
    }
    const ground = painted.doc.entities!.find((e) => e.id === `fill-${cell.key}-ground`) as { rect: number[] };
    const wet = [river.x - river.widthM / 2, river.x + river.widthM / 2];
    expect(ground.rect[2] <= wet[0] || ground.rect[0] >= wet[1]).toBe(true);
    valid(painted.doc);
  });
});
