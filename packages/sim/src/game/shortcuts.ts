import { SHORTCUT_WIDTH_M } from '@metro/content';
import { clamp } from '../engine/math';
import { sampleSpline, type SplinePoint } from '../engine/spline';
import type { CityRoadGraph } from './cityBake';
import { edgeHeightAt } from './roadNetwork';

/*
 * Ways across open ground (`roads.shortcuts` of a level). They are no roads:
 * nobody draws them in the game, traffic never hears of them, and neither do the
 * course of a race and how far its cars have come.
 */

/** Where a shortcut leaves a road: between its nodes `a` and `b`, or at one of them (`t` 0 or 1). */
export interface RoadEnd {
  a: number;
  b: number;
  t: number;
}

export interface Shortcut {
  /** The curve from the middle of one road to the middle of the other, in short pieces. */
  points: SplinePoint[];
  ends: [RoadEnd, RoadEnd];
}

/** A control point as in a level's file, where height and width may be left out. */
export type ShortcutPoint = Readonly<{ x: number; z: number; y?: number; widthM?: number }>;
export type LevelShortcut = Readonly<{ points: readonly ShortcutPoint[] }>;

/** An end this far off the asphalt still belongs to that road, m. */
const JOIN_M = 6;
/** Nearer than this to a junction or bend it leaves from there, m. */
const AT_NODE_M = 3;
/** The curve is driven in pieces about this long, m. */
const PIECE_M = 6;
/** Raised roads have no way off, m. */
const GROUND_M = 0.3;

/** The curve cars drive through the control points of a shortcut. */
export const shortcutCurve = (points: readonly ShortcutPoint[]): SplinePoint[] =>
  sampleSpline(points.map(({ x, z, y = 0, widthM = SHORTCUT_WIDTH_M }) => ({ x, y, z, widthM })), PIECE_M);

/** The road on the ground that a shortcut's end is on, and where; null if there is none there. */
function roadEndAt({ nodes, edges = [] }: CityRoadGraph, x: number, z: number): { end: RoadEnd; at: { x: number; z: number } } | null {
  let best: { end: RoadEnd; at: { x: number; z: number } } | null = null;
  let bestOff = JOIN_M;
  for (const e of edges) {
    const [a, b] = [nodes[e.a], nodes[e.b]];
    if (!a.neighbors.includes(e.b) || edgeHeightAt(nodes, e, x, z) > GROUND_M) continue;
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const length = Math.hypot(dx, dz) || 1;
    const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / (length * length), 0, 1);
    const off = Math.hypot(a.x + dx * t - x, a.z + dz * t - z) - e.halfWidth;
    if (off >= bestOff) continue;
    bestOff = off;
    const at = t * length < AT_NODE_M ? 0 : (1 - t) * length < AT_NODE_M ? 1 : t;
    best = { end: { a: e.a, b: e.b, t: at }, at: { x: a.x + dx * at, z: a.z + dz * at } };
  }
  return best;
}

/** A level's shortcuts, tied to the roads they lead to; `null` in place of one with an end that is on no road on the ground. */
export function layShortcuts(graph: CityRoadGraph, drawn: readonly Readonly<LevelShortcut>[]): (Shortcut | null)[] {
  return drawn.map(({ points }) => {
    const [from, to] = [points[0], points[points.length - 1]];
    const [first, last] = [from, to].map(({ x, z }) => roadEndAt(graph, x, z));
    if (!first || !last) return null;
    return { points: shortcutCurve([{ ...from, ...first.at }, ...points.slice(1, -1), { ...to, ...last.at }]), ends: [first.end, last.end] };
  });
}

/** Whether (x, z) is on one of the shortcuts, or within `padM` of it: nothing may stand there. */
export function onShortcut(shortcuts: readonly Shortcut[], x: number, z: number, padM = 0): boolean {
  return shortcuts.some(({ points }) =>
    points.some((b, i) => {
      if (i === 0) return false;
      const a = points[i - 1];
      const [dx, dz] = [b.x - a.x, b.z - a.z];
      const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1), 0, 1);
      return Math.hypot(a.x + dx * t - x, a.z + dz * t - z) < (a.widthM + b.widthM) / 4 + padM;
    }),
  );
}
