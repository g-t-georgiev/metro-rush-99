/*
 * Finds what is wrong with a city's road layout: raised roads that run inside
 * another road or too low over one, raised roads that end in the air, and
 * streets that nothing leads to.
 *
 *   bun scripts/levels/roadFaults.ts <level id>
 */
import { bakeLevel, type CityBake } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { DECK_OPEN_FROM_M } from '@metro/sim/game/deckWalls';
import { type CityRoadEdge, coversPoint, edgeHeightAt, edgesNear, nodeY } from '@metro/sim/game/roadNetwork';

/** Up to this much over a lane, the wedges and the wheels make it a slope. */
const LEVEL_M = 0.35;
/** Rounding, and the little a deck sags between its points. */
const SLACK_M = 0.05;
const STEP_M = 1;
/** The very edge of a road does not count: rounding. */
const EDGE_M = 0.3;
/** A car's middle keeps about this far off the edge of its road. */
export const LANE_EDGE_M = 1.4;
/** Shorter than this, no vehicle fits in between. */
const SHORT_M = 3;
/** A road out of town, or one that ends on another without a common point. */
const JOINED_M = 1;
/** Roads this near to the map's edge go on outside it. */
const BESIDE_EDGE_M = 20;
/** Two roads go off to the same side when they part by less than 60 degrees. */
const SAME_SIDE_COS = 0.5;

export interface Overlap {
  over: CityRoadEdge;
  under: CityRoadEdge;
  lengthM: number;
  worstM: number;
  x: number;
  z: number;
}

/** Stretches of road, all but `edgeM` at either side, with another road over it, too low to drive under and too high to be one road. */
export function roadOverlaps(bake: CityBake, edgeM = EDGE_M): Overlap[] {
  const { nodes, edges = [] } = bake.roadGraph;
  const found = new Map<string, Overlap>();
  for (const under of edges) {
    const [a, b] = [nodes[under.a], nodes[under.b]];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 0.5) continue;
    const [ux, uz] = [(b.x - a.x) / len, (b.z - a.z) / len];
    const reach = Math.max(0, under.halfWidth - edgeM);
    const steps = Math.max(1, Math.round(len / STEP_M));
    for (let i = 0; i < steps; i++) {
      const along = ((i + 0.5) / steps) * len;
      const here = new Map<CityRoadEdge, { gap: number; x: number; z: number }>();
      for (const side of [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1]) {
        const [x, z] = [a.x + ux * along - uz * reach * side, a.z + uz * along + ux * reach * side];
        const y = edgeHeightAt(nodes, under, x, z);
        for (const over of edgesNear(nodes, edges, x, z)) {
          if (over === under || !coversPoint(nodes, over, x, z)) continue;
          const [p, q] = [nodes[over.a], nodes[over.b]];
          // Off its square ends a deck covers nothing.
          if ((x - p.x) * (q.x - p.x) + (z - p.z) * (q.z - p.z) < 0 || (x - q.x) * (p.x - q.x) + (z - q.z) * (p.z - q.z) < 0) continue;
          const gap = edgeHeightAt(nodes, over, x, z) - y;
          if (gap > LEVEL_M && gap < DECK_OPEN_FROM_M - SLACK_M && gap > (here.get(over)?.gap ?? 0)) here.set(over, { gap, x, z });
        }
      }
      for (const [over, { gap, x, z }] of here) {
        const key = `${over.a}-${over.b}/${under.a}-${under.b}`;
        const o = found.get(key) ?? { over, under, lengthM: 0, worstM: 0, x, z };
        o.lengthM += len / steps;
        if (gap > o.worstM) [o.worstM, o.x, o.z] = [gap, x, z];
        found.set(key, o);
      }
    }
  }
  return [...found.values()].filter((o) => o.lengthM >= SHORT_M).sort((a, b) => b.lengthM - a.lengthM);
}

/** Raised roads that end in the air inside the map. */
export function endsInTheAir(bake: CityBake): Array<{ id: number; x: number; y: number; z: number }> {
  const { nodes, edges = [] } = bake.roadGraph;
  const uses = new Map<number, number>();
  for (const e of edges) for (const id of [e.a, e.b]) uses.set(id, (uses.get(id) ?? 0) + 1);
  const exits = [...bake.elevatedEdgeExits, ...bake.groundBoundaryStubs];
  return nodes
    .filter((n) => nodeY(n) > LEVEL_M && uses.get(n.id) === 1 && !exits.some((x) => Math.hypot(x.x - n.x, x.z - n.z) < JOINED_M || Math.hypot(x.edgeX - n.x, x.edgeZ - n.z) < JOINED_M))
    .map((n) => ({ id: n.id, x: n.x, y: nodeY(n), z: n.z }));
}

/**
 * Raised junctions whose roads all go off to the same side: the road that should come from the other side is missing, so
 * the edge there ends in the air. Not those beside the map's edge, where the road goes on outside.
 */
export function forksInTheAir(bake: CityBake): Array<{ id: number; x: number; y: number; z: number }> {
  const { nodes, edges = [] } = bake.roadGraph;
  const ways = new Map<number, Array<{ x: number; z: number }>>();
  for (const e of edges)
    for (const [from, to] of [
      [nodes[e.a], nodes[e.b]],
      [nodes[e.b], nodes[e.a]],
    ]) {
      const len = Math.hypot(to.x - from.x, to.z - from.z);
      if (len > 0) ways.set(from.id, [...(ways.get(from.id) ?? []), { x: (to.x - from.x) / len, z: (to.z - from.z) / len }]);
    }
  return nodes
    .filter((n) => {
      const out = ways.get(n.id) ?? [];
      const inside = Math.max(Math.abs(n.x), Math.abs(n.z)) < bake.halfExtent - BESIDE_EDGE_M;
      return inside && nodeY(n) > LEVEL_M && out.length > 1 && out.every((a) => out.every((b) => a.x * b.x + a.z * b.z > SAME_SIDE_COS));
    })
    .map((n) => ({ id: n.id, x: n.x, y: nodeY(n), z: n.z }));
}

/** Groups of streets that no other road leads to, all but the largest. */
export function cutOffStreets(bake: CityBake): number[][] {
  const { nodes, edges = [] } = bake.roadGraph;
  const links = new Map<number, number[]>();
  for (const e of edges)
    for (const [from, to] of [
      [e.a, e.b],
      [e.b, e.a],
    ])
      links.set(from, [...(links.get(from) ?? []), to]);
  const seen = new Set<number>();
  const groups: number[][] = [];
  for (const n of nodes) {
    if (seen.has(n.id) || !links.has(n.id)) continue;
    const group = [n.id];
    seen.add(n.id);
    for (const id of group) for (const to of links.get(id)!) if (!seen.has(to)) seen.add(to), group.push(to);
    groups.push(group);
  }
  return groups.sort((a, b) => b.length - a.length).slice(1);
}

if (import.meta.main) {
  const bake = bakeLevel(getLevel(process.argv[2]), GAME_CONTENT);
  const { nodes } = bake.roadGraph;
  const at = (n: { x: number; z: number }) => `(${Math.round(n.x)},${Math.round(n.z)})`;
  const name = (e: CityRoadEdge) => `${e.a}-${e.b}${at(nodes[e.a])}y${nodeY(nodes[e.a]).toFixed(1)}→${at(nodes[e.b])}y${nodeY(nodes[e.b]).toFixed(1)} w${e.halfWidth * 2}`;
  for (const o of roadOverlaps(bake)) console.log(`overlap ${o.lengthM.toFixed(0)} m, ${o.worstM.toFixed(1)} m high at ${at(o)}: ${name(o.over)} over ${name(o.under)}${[o.over.a, o.over.b].some((id) => id === o.under.a || id === o.under.b) ? ' FORK' : ''}`);
  for (const n of endsInTheAir(bake)) console.log(`ends in the air ${n.id} ${at(n)} y${n.y.toFixed(1)}`);
  for (const n of forksInTheAir(bake)) console.log(`forks in the air ${n.id} ${at(n)} y${n.y.toFixed(1)}`);
  for (const g of cutOffStreets(bake)) console.log(`cut off: ${g.length} junctions at ${at(nodes[g[0]])}`);
}
