/*
 * Gives a level's roads the names of the streets they are, from OpenStreetMap
 * files of the same area. Only `name` changes: no point, width or kind, so
 * the city, its missions and best times stay as they are (no `revision` bump).
 * Roads the files do not cover keep the name they have.
 *
 *   bun scripts/levels/nameRoads.ts <midtown|chicago> <OpenStreetMap files...>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { formatContentJson } from '@metro/content';
import type { LevelDoc } from '../../src/editor/levelEdits';
import { type OsmData, parseOsm } from '../../src/editor/osm/osmData';
import { roadOf, streetNameOf } from '../../src/editor/osm/osmToLevel';

/** The middle of each city on the map, as when it was imported. */
const CENTERS: Record<string, readonly [lat: number, lon: number]> = { midtown: [34.0466, -118.2551], chicago: [41.883, -87.63] };
/** The road on the map is at most this far from ours, m, and turned from it at most this much (cosine). */
const NEAR_M = 9;
const SAME_WAY_COS = 0.9;
/** One of another kind, or that runs one way where ours does not, counts as this much further off, m: side by side, they are told apart by it. */
const OTHER_KIND_M = 4;
const STEP_M = 6;
const CELL_M = 40;

type Road = NonNullable<LevelDoc['roads']['paths']>[number];
interface Piece {
  a: readonly [number, number];
  b: readonly [number, number];
  kind: string;
  oneWay: boolean;
  name: string | undefined;
}

/** The name each road should have by the map; null where the map has no such road, '' where it has one without a name. */
export function namesFor(roads: readonly Readonly<Road>[], data: Readonly<OsmData>, [lat0, lon0]: readonly [number, number]): (string | null)[] {
  const mPerLon = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const cells = new Map<string, Piece[]>();
  for (const way of data.ways) {
    const road = roadOf(way.tags);
    if (!road) continue;
    const pts = way.coords.map(([lat, lon]): [number, number] => [(lon - lon0) * mPerLon, -(lat - lat0) * 110_574]);
    for (let i = 1; i < pts.length; i++) {
      const [a, b] = [pts[i - 1], pts[i]];
      const piece: Piece = { a, b, kind: road.kind, oneWay: road.oneWay !== 0, name: streetNameOf(way.tags) };
      for (let cx = Math.floor((Math.min(a[0], b[0]) - NEAR_M) / CELL_M); cx <= (Math.max(a[0], b[0]) + NEAR_M) / CELL_M; cx++)
        for (let cz = Math.floor((Math.min(a[1], b[1]) - NEAR_M) / CELL_M); cz <= (Math.max(a[1], b[1]) + NEAR_M) / CELL_M; cz++) {
          const key = `${cx},${cz}`;
          cells.set(key, [...(cells.get(key) ?? []), piece]);
        }
    }
  }
  return roads.map((road) => {
    const votes = new Map<string | null, number>();
    for (let i = 1; i < road.points.length; i++) {
      const [p, q] = [road.points[i - 1], road.points[i]];
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (len === 0) continue;
      const [ux, uz] = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
      const steps = Math.max(1, Math.round(len / STEP_M));
      for (let k = 0; k < steps; k++) {
        const x = p[0] + ux * len * ((k + 0.5) / steps);
        const z = p[1] + uz * len * ((k + 0.5) / steps);
        const there = pieceAt(cells.get(`${Math.floor(x / CELL_M)},${Math.floor(z / CELL_M)}`) ?? [], x, z, ux, uz, road);
        const name = there ? (there.name ?? '') : null;
        votes.set(name, (votes.get(name) ?? 0) + len / steps);
      }
    }
    return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  });
}

function pieceAt(pieces: readonly Piece[], x: number, z: number, ux: number, uz: number, road: Readonly<Road>): Piece | null {
  let best: Piece | null = null;
  let bestM = Infinity;
  for (const s of pieces) {
    // A ramp is no street, however near it runs: files with named roads only do not have the ramp itself.
    if ((s.kind === 'freeway') !== (road.kind === 'freeway')) continue;
    const [dx, dz] = [s.b[0] - s.a[0], s.b[1] - s.a[1]];
    const len = Math.hypot(dx, dz);
    if (len === 0 || Math.abs(dx * ux + dz * uz) < SAME_WAY_COS * len) continue;
    const t = Math.max(0, Math.min(1, ((x - s.a[0]) * dx + (z - s.a[1]) * dz) / len ** 2));
    const d = Math.hypot(s.a[0] + dx * t - x, s.a[1] + dz * t - z);
    const cost = d + (s.kind === (road.kind ?? 'street') ? 0 : OTHER_KIND_M) + (s.oneWay === (road.oneWay ?? false) ? 0 : OTHER_KIND_M);
    if (d < NEAR_M && cost < bestM) [best, bestM] = [s, cost];
  }
  return best;
}

if (import.meta.main) {
  const [id, ...files] = process.argv.slice(2);
  const center = CENTERS[id];
  if (!center || files.length === 0) throw new Error('usage: nameRoads.ts <midtown|chicago> <OpenStreetMap files...>');
  const at = `content/levels/${id}/level.json`;
  const level = JSON.parse(readFileSync(at, 'utf8')) as LevelDoc;
  const roads = level.roads.paths ?? [];
  const data = files.map((f) => parseOsm(readFileSync(f, 'utf8')));
  const names = namesFor(roads, { bounds: null, relations: [], ways: data.flatMap((d) => d.ways) }, center);
  let [covered, named, all] = [0, 0, 0];
  level.roads.paths = roads.map((road, i): Road => {
    const lengthM = road.points.reduce((s, p, k) => s + (k ? Math.hypot(p[0] - road.points[k - 1][0], p[1] - road.points[k - 1][1]) : 0), 0);
    const { name: had, ...rest } = road;
    const name = names[i] ?? had;
    all += lengthM;
    if (names[i] !== null) covered += lengthM;
    if (name) named += lengthM;
    return name ? { ...rest, name } : rest;
  });
  writeFileSync(at, formatContentJson(level));
  console.log(`${id}: ${(all / 1000).toFixed(0)} km of road, ${((100 * covered) / all).toFixed(0)}% on the map given, ${((100 * named) / all).toFixed(0)}% named, ${new Set(level.roads.paths.map((r) => r.name)).size} streets`);
}
