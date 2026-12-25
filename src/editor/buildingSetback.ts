import { type Level, parseContent } from '@metro/content';
import { levelRoadNetwork, SIDEWALK_M } from '@metro/sim/game/cityBake';
import { type CityRoadEdge, isDeckEdge } from '@metro/sim/game/roadNetwork';
import type { LevelDoc } from './levelEdits';
import { segmentToRect } from './osm/geometry';
import { lineBounds, PlaceIndex } from './placeIndex';

/*
 * Buildings keep off the sidewalks. A building's side that stands on one is
 * drawn back until the whole sidewalk is free, or, on a lot too shallow for
 * that, as much of it as leaves a sensible building. It only ever gets smaller,
 * so it can run into nothing it was clear of before.
 */

/** Every building leaves at least this much of a sidewalk to walk on. */
export const LEAST_WALK_M = 2.5;
/** What the editor calls a building on the sidewalk: files hold tenths of a metre and turns in four places. */
export const WALK_SLACK_M = 0.1;
/** The sidewalk's own width and what must be left of it, tried in this order. */
const WALKS_M = [SIDEWALK_M, 3.25, LEAST_WALK_M];
/** A building keeps this much of each side, and is never thinner than `THINNEST_M`, for the wider walks... */
const KEEP_SHARE = 0.7;
const THINNEST_M = 8;
/** ...and is dropped if even the least walk would leave less than this. */
const DROP_BELOW_M = 4;
/** Drawn back a little further than asked, for the rounding. */
const ROUNDING_M = 0.06;

/** A street with a sidewalk: its middle line and the half width of its asphalt. */
export interface Curb {
  a: [number, number];
  b: [number, number];
  half: number;
}

/** A footprint, turned as a building's mesh turns. */
export interface Footprint {
  x: number;
  z: number;
  w: number;
  d: number;
  yawRad: number;
}

type Entity = NonNullable<LevelDoc['entities']>[number];
type Building = Entity & { at: number[]; size: number[]; yawRad?: number };

/** The streets of a level that have a sidewalk (the ones `bake.sidewalkEdges` lists). */
export function levelCurbs(doc: LevelDoc): Curb[] {
  const parsed = parseContent(JSON.parse(JSON.stringify({ ...doc, entities: (doc.entities ?? []).filter((e) => e.kind === 'river'), missions: [], population: undefined })), 'level');
  if (!parsed.ok) throw new Error(parsed.errors.slice(0, 5).join('\n'));
  const { nodes, edges } = levelRoadNetwork(parsed.value as Level);
  return curbsOf(nodes, edges.filter((e) => e.path && !e.freeway && !isDeckEdge(nodes, e)), 0);
}

/** `walkM`: how much wider than their asphalt the edges are. */
export function curbsOf(nodes: ReadonlyArray<{ x: number; z: number }>, edges: readonly CityRoadEdge[], walkM: number): Curb[] {
  return edges.map((e) => ({ a: [nodes[e.a].x, nodes[e.a].z], b: [nodes[e.b].x, nodes[e.b].z], half: e.halfWidth - walkM }));
}

export class CurbIndex {
  private readonly index: PlaceIndex<Curb>;

  constructor(curbs: readonly Curb[]) {
    this.index = new PlaceIndex(curbs, (c) => lineBounds(c.a[0], c.a[1], c.b[0], c.b[1], c.half + SIDEWALK_M));
  }

  /** Metres of sidewalk a footprint leaves free where it leaves least (below 0 on the asphalt); `SIDEWALK_M` when it is clear. */
  public walkLeft(f: Footprint): number {
    let left = SIDEWALK_M;
    for (const c of this.near(f)) left = Math.min(left, gapTo(f, c));
    return left;
  }

  public near(f: Footprint): Curb[] {
    return this.index.near(lineBounds(f.x, f.z, f.x, f.z, Math.hypot(f.w, f.d) / 2));
  }
}

/** The footprint with a sidewalk kept free round it, or null when nothing sensible is left. */
export function setBack(f: Footprint, curbs: CurbIndex): Footprint | null {
  if (curbs.walkLeft(f) >= SIDEWALK_M) return f;
  for (const walkM of WALKS_M) {
    const back = drawBack(f, curbs, walkM);
    if (!back) continue;
    const enough = (now: number, was: number) => now >= Math.min(was, THINNEST_M) && now >= was * KEEP_SHARE;
    const last = walkM === LEAST_WALK_M;
    if (last ? Math.min(back.w, back.d) >= DROP_BELOW_M : enough(back.w, f.w) && enough(back.d, f.d)) return back;
  }
  return null;
}

/** Draws sides back, each time the one that costs least floor, until every curb is `walkM` away. */
function drawBack(f: Footprint, curbs: CurbIndex, walkM: number): Footprint | null {
  let box = f;
  const near = curbs.near(f);
  for (let round = 0; round < 12; round++) {
    let worst: Curb | null = null;
    let least = walkM - 1e-6;
    for (const c of near) {
      const gap = gapTo(box, c);
      if (gap < least) [worst, least] = [c, gap];
    }
    if (!worst) return box;
    let best: Footprint | null = null;
    for (let side = 0; side < 4; side++) {
      const cut = cutSide(box, side, worst, walkM);
      if (cut && (!best || cut.w * cut.d > best.w * best.d)) best = cut;
    }
    if (!best) return null;
    box = best;
  }
  return null;
}

/** One side (0..3: +w, -w, +d, -d) drawn back just far enough to be `walkM` from the curb. */
function cutSide(f: Footprint, side: number, curb: Curb, walkM: number): Footprint | null {
  const depth = side < 2 ? f.w : f.d;
  const by = (m: number) => shrink(f, side, m);
  let hi = depth - 1;
  if (hi <= 0 || gapTo(by(hi), curb) < walkM) return null;
  let lo = 0;
  while (hi - lo > 0.01) {
    const mid = (lo + hi) / 2;
    if (gapTo(by(mid), curb) < walkM) lo = mid;
    else hi = mid;
  }
  return by(Math.min(depth - 1, hi + ROUNDING_M));
}

function shrink(f: Footprint, side: number, m: number): Footprint {
  const sign = side % 2 === 0 ? 1 : -1;
  const [c, s] = [Math.cos(f.yawRad), Math.sin(f.yawRad)];
  // Local x runs along (cos, -sin) and local z along (sin, cos), as a mesh turns.
  const [ux, uz] = side < 2 ? [c, -s] : [s, c];
  return { ...f, x: f.x - (ux * sign * m) / 2, z: f.z - (uz * sign * m) / 2, w: side < 2 ? f.w - m : f.w, d: side < 2 ? f.d : f.d - m };
}

/** From a footprint to a curb: 0 at the curb itself, negative on the asphalt. */
function gapTo(f: Footprint, curb: Curb): number {
  const [c, s] = [Math.cos(f.yawRad), Math.sin(f.yawRad)];
  const local = ([x, z]: [number, number]): [number, number] => [(x - f.x) * c - (z - f.z) * s, (x - f.x) * s + (z - f.z) * c];
  return segmentToRect(local(curb.a), local(curb.b), f.w / 2, f.d / 2) - curb.half;
}

export function footprintOf(e: Entity): Footprint | null {
  if (e.kind !== 'building' || !('at' in e) || !('size' in e) || !Array.isArray(e.size)) return null;
  const b = e as Building;
  return { x: b.at[0], z: b.at[2], w: b.size[0], d: b.size[2], yawRad: b.yawRad ?? 0 };
}

export interface SetBackReport {
  drawnBack: number;
  dropped: number;
}

/**
 * Applies the rule to a level's buildings (those `which` names, or all with a
 * size of their own). Changes `doc.entities`; roads and all else stay as they are.
 */
export function setBuildingsBack(doc: LevelDoc, which: (e: Entity) => boolean = () => true): SetBackReport {
  const report: SetBackReport = { drawnBack: 0, dropped: 0 };
  const curbs = new CurbIndex(levelCurbs(doc));
  const r1 = (v: number) => Math.round(v * 10) / 10;
  doc.entities = (doc.entities ?? []).flatMap((e) => {
    const f = which(e) ? footprintOf(e) : null;
    if (!f) return [e];
    const back = setBack(f, curbs);
    if (back === f) return [e];
    if (!back) {
      report.dropped++;
      return [];
    }
    report.drawnBack++;
    const b = e as Building;
    return [{ ...b, at: [r1(back.x), b.at[1], r1(back.z)], size: [Math.floor(back.w * 10) / 10, b.size[1], Math.floor(back.d * 10) / 10] } as Entity];
  });
  return report;
}
