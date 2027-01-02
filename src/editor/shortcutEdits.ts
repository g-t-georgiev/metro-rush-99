import { layShortcuts, shortcutCurve } from '@metro/sim/game/shortcuts';
import type { SplinePoint } from '@metro/sim/engine/spline';
import type { CityBake } from '@metro/sim/game/cityBake';
import type { EditResult, LevelDoc } from './levelEdits';

/*
 * Edits for the ways across open ground that racers and chasing police may take
 * (`roads.shortcuts`): a few control points with a smooth curve through them.
 */

export type ShortcutDoc = NonNullable<LevelDoc['roads']['shortcuts']>[number];
export type ShortcutPointDoc = ShortcutDoc['points'][number];

const snap = (v: number): number => Math.round(v);
const snapFine = (v: number): number => Math.round(v * 10) / 10;

export const shortcutList = (doc: LevelDoc): ShortcutDoc[] => doc.roads.shortcuts ?? [];

/** With none left the level goes without the list, as before the first one. */
function withShortcuts(doc: LevelDoc, shortcuts: ShortcutDoc[]): LevelDoc {
  const { shortcuts: _, ...roads } = doc.roads;
  return { ...doc, roads: shortcuts.length > 0 ? { ...roads, shortcuts } : roads };
}

const withPoints = (doc: LevelDoc, index: number, points: ShortcutPointDoc[]): LevelDoc =>
  withShortcuts(doc, shortcutList(doc).map((s, i) => (i === index ? { ...s, points } : s)));

/** Why these points make no shortcut, or null when they do. Whether cars can drive it is for the warnings. */
function problem(doc: LevelDoc, points: readonly ShortcutPointDoc[]): string | null {
  if (points.length < 2) return 'a shortcut needs at least two points';
  const h = doc.bounds.halfExtent;
  const out = points.find(({ x, z }) => Math.abs(x) > h || Math.abs(z) > h);
  if (out) return `the point (${out.x}, ${out.z}) is off the map (±${h} m)`;
  return points.some((p, i) => i > 0 && p.x === points[i - 1].x && p.z === points[i - 1].z) ? 'two points of a shortcut are on top of each other' : null;
}

function changed(doc: LevelDoc, index: number, points: ShortcutPointDoc[]): EditResult {
  const error = problem(doc, points);
  return error ? { ok: false, error } : { ok: true, doc: withPoints(doc, index, points) };
}

const missing = (index: number, k: number): EditResult => ({ ok: false, error: `no point ${k} on shortcut ${index}` });

export function addShortcut(doc: LevelDoc, points: ReadonlyArray<readonly [number, number]>): EditResult {
  const shortcut: ShortcutDoc = { points: points.map(([x, z]) => ({ x: snap(x), z: snap(z) })) };
  const error = problem(doc, shortcut.points);
  return error ? { ok: false, error } : { ok: true, doc: withShortcuts(doc, [...shortcutList(doc), shortcut]) };
}

export function removeShortcut(doc: LevelDoc, index: number): EditResult {
  if (!shortcutList(doc)[index]) return { ok: false, error: `no shortcut ${index}` };
  return { ok: true, doc: withShortcuts(doc, shortcutList(doc).filter((_, i) => i !== index)) };
}

/** Moves point `k` to (x, z), with its height and width. */
export function moveShortcutPoint(doc: LevelDoc, index: number, k: number, x: number, z: number): EditResult {
  const points = shortcutList(doc)[index]?.points;
  const p = points?.[k];
  if (!p) return missing(index, k);
  const to = { ...p, x: snap(x), z: snap(z) };
  if (to.x === p.x && to.z === p.z) return { ok: true, doc };
  return changed(doc, index, points.map((q, i) => (i === k ? to : q)));
}

/** A new point between `k` and `k + 1`, as high and wide as the one before it. */
export function insertShortcutPoint(doc: LevelDoc, index: number, k: number, x: number, z: number): EditResult {
  const points = shortcutList(doc)[index]?.points;
  if (!points?.[k + 1]) return missing(index, k + 1);
  return changed(doc, index, [...points.slice(0, k + 1), { ...points[k], x: snap(x), z: snap(z) }, ...points.slice(k + 1)]);
}

export function removeShortcutPoint(doc: LevelDoc, index: number, k: number): EditResult {
  const points = shortcutList(doc)[index]?.points;
  if (!points?.[k]) return missing(index, k);
  if (points.length <= 2) return { ok: false, error: 'a shortcut keeps at least two points (delete the shortcut instead)' };
  return changed(doc, index, points.filter((_, i) => i !== k));
}

/** Sets the height or the width at point `k`; `undefined` puts back the usual one. */
export function setShortcutPoint(doc: LevelDoc, index: number, k: number, key: 'y' | 'widthM', value: number | undefined): EditResult {
  const points = shortcutList(doc)[index]?.points;
  if (!points?.[k]) return missing(index, k);
  if (value !== undefined && !(key === 'y' ? value >= 0 : value > 0)) return { ok: false, error: key === 'y' ? 'a height is 0 or more' : 'a width is more than 0' };
  const { [key]: _, ...rest } = points[k];
  const to: ShortcutPointDoc = value === undefined ? rest : { ...rest, [key]: snapFine(value) };
  return changed(doc, index, points.map((q, i) => (i === k ? to : q)));
}

/** The curve cars drive, from road to road, and whether both its ends are on one; without a road there it ends where it was drawn. */
export function curveOf(bake: CityBake | null, { points }: Pick<ShortcutDoc, 'points'>): { curve: SplinePoint[]; joined: boolean } {
  const laid = bake ? layShortcuts(bake.roadGraph, [{ points }])[0] : null;
  return laid ? { curve: laid.points, joined: true } : { curve: shortcutCurve(points), joined: false };
}

/** The shortcut at (x, z), the nearest one where two cross. */
export function shortcutAt(doc: LevelDoc, bake: CityBake | null, x: number, z: number, slackM = 2): number | null {
  let best: number | null = null;
  let bestM = Infinity;
  shortcutList(doc).forEach((s, i) => {
    for (const p of curveOf(bake, s).curve) {
      const m = Math.hypot(p.x - x, p.z - z);
      // The curve's points are a few meters apart.
      if (m < p.widthM / 2 + slackM && m < bestM) [best, bestM] = [i, m];
    }
  });
  return best;
}
