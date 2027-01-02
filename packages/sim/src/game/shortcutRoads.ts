import type { DrivingRules } from '@metro/content';
import type { CityRoadGraph, CityRoadNode } from './cityBake';
import { type CityRoadEdge, roadEdgeKey } from './roadNetwork';
import type { RoadEnd, Shortcut } from './shortcuts';

/*
 * The roads as racing drivers and cops on a chase know them: the city's own with
 * the shortcuts added. Whoever may use those plans on this graph, and nobody else
 * ever sees it.
 */

/** What the roads with shortcuts know besides. */
export interface ShortcutWays {
  /** Nodes from this one on are not the city's own: places where a shortcut begins, ends or bends. */
  readonly firstNode: number;
  /** A piece of a road that a shortcut's end cuts in two: which road it is part of, and what share of it. */
  readonly partOf: ReadonlyMap<number, { road: number; share: number }>;
  /** The first and the last piece of each shortcut, and which share of the price for using one is paid there. */
  readonly tolls: ReadonlyMap<number, number>;
  /** The pieces of all shortcuts. */
  readonly pieces: ReadonlySet<number>;
}

const graphs = new WeakMap<CityRoadGraph, CityRoadGraph>();

/** The city's roads as somebody may use them who goes by `rules`: with the shortcuts, or as they are. There are none while a circuit has the streets closed. */
export function roadsFor(city: { roadGraph: CityRoadGraph; shortcuts?: readonly Shortcut[]; circuitActive?: boolean }, rules: Readonly<Pick<DrivingRules, 'shortcuts'>>): CityRoadGraph {
  const { roadGraph, shortcuts = [] } = city;
  if (rules.shortcuts === 'never' || shortcuts.length === 0 || city.circuitActive) return roadGraph;
  let graph = graphs.get(roadGraph);
  if (!graph) graphs.set(roadGraph, (graph = withShortcuts(roadGraph, shortcuts)));
  return graph;
}

/** How many meters a shortcut has to save for somebody who goes by `rules`. */
export const shortcutPrice = ({ shortcuts }: Readonly<Pick<DrivingRules, 'shortcuts'>>): number => (shortcuts === 'never' ? Infinity : shortcuts);

const swapped = (ids: readonly number[] | undefined, from: number, to: number): number[] | undefined => ids?.map((id) => (id === from ? to : id));

/** The roads with the shortcuts added: the city's nodes keep their numbers, and a road is cut in two where a shortcut leaves it. */
export function withShortcuts(graph: CityRoadGraph, shortcuts: readonly Shortcut[]): CityRoadGraph {
  const nodes: CityRoadNode[] = graph.nodes.slice();
  const own = nodes.length;
  /** A copy of a city's node that may be changed here. */
  const change = (id: number, with_: Partial<CityRoadNode>): void => void (nodes[id] = { ...nodes[id], ...with_ });
  const add = (x: number, z: number, y = 0): number => nodes.push({ id: nodes.length, x, z, y, neighbors: [] }) - 1;

  // Where each road is cut, from its `a` on.
  const cuts = new Map<number, { t: number; id: number }[]>();
  const nodeOf = ({ a, b, t }: RoadEnd): number => {
    if (t === 0 || t === 1) return t === 0 ? a : b;
    const key = roadEdgeKey(a, b);
    const list = cuts.get(key) ?? [];
    cuts.set(key, list);
    const known = list.find((c) => c.t === t);
    if (known) return known.id;
    const [from, to] = [graph.nodes[a], graph.nodes[b]];
    const id = add(from.x + (to.x - from.x) * t, from.z + (to.z - from.z) * t, (from.y ?? 0) + ((to.y ?? 0) - (from.y ?? 0)) * t);
    list.push({ t, id });
    return id;
  };
  const ends = shortcuts.map((s) => s.ends.map(nodeOf));

  const partOf = new Map<number, { road: number; share: number }>();
  const edges: CityRoadEdge[] = [];
  for (const e of graph.edges ?? []) {
    const key = roadEdgeKey(e.a, e.b);
    const list = cuts.get(key)?.sort((p, q) => p.t - q.t);
    if (!list) {
      edges.push(e);
      continue;
    }
    const chain = [e.a, ...list.map((c) => c.id), e.b];
    const places = [0, ...list.map((c) => c.t), 1];
    const [there, back] = [[e.a, e.b], [e.b, e.a]].map(([from, to]) => graph.nodes[from].trafficOut?.includes(to) ?? true);
    change(e.a, { neighbors: swapped(nodes[e.a].neighbors, e.b, chain[1]), trafficOut: swapped(nodes[e.a].trafficOut, e.b, chain[1]) });
    change(e.b, { neighbors: swapped(nodes[e.b].neighbors, e.a, chain[chain.length - 2]), trafficOut: swapped(nodes[e.b].trafficOut, e.a, chain[chain.length - 2]) });
    for (let i = 1; i < chain.length; i++) {
      edges.push({ ...e, a: chain[i - 1], b: chain[i] });
      partOf.set(roadEdgeKey(chain[i - 1], chain[i]), { road: key, share: places[i] - places[i - 1] });
      if (i < chain.length - 1) change(chain[i], { neighbors: [chain[i - 1], chain[i + 1]], trafficOut: [...(back ? [chain[i - 1]] : []), ...(there ? [chain[i + 1]] : [])] });
    }
  }

  const tolls = new Map<number, number>();
  const pieces = new Set<number>();
  shortcuts.forEach(({ points }, k) => {
    const chain = [ends[k][0], ...points.slice(1, -1).map(({ x, z, y }) => add(x, z, y)), ends[k][1]];
    for (let i = 1; i < chain.length; i++) {
      const [a, b] = [chain[i - 1], chain[i]];
      if (a === b || nodes[a].neighbors.includes(b)) continue;
      // Either way may be driven, also off and onto a one-way road.
      for (const [from, to] of [[a, b], [b, a]]) {
        const { neighbors, trafficOut } = nodes[from];
        change(from, { neighbors: [...neighbors, to], trafficOut: trafficOut && [...trafficOut, to] });
      }
      const key = roadEdgeKey(a, b);
      edges.push({ a, b, halfWidth: (points[i - 1].widthM + points[i].widthM) / 4, path: true });
      pieces.add(key);
      const share = (i === 1 ? 0.5 : 0) + (i === chain.length - 1 ? 0.5 : 0);
      if (share > 0) tolls.set(key, share);
    }
  });
  return { ...graph, nodes, edges, ways: { firstNode: own, partOf, tolls, pieces } };
}

/** A way by node numbers without the places where it only drives past the end of a shortcut. */
export function withoutPassing({ ways }: CityRoadGraph, ids: number[]): number[] {
  if (!ways || ids.every((id) => id < ways.firstNode)) return ids;
  const cut = (i: number): boolean => i > 0 && i < ids.length && ways.pieces.has(roadEdgeKey(ids[i - 1], ids[i]));
  return ids.filter((id, i) => id < ways.firstNode || i === 0 || i === ids.length - 1 || cut(i) || cut(i + 1));
}

/** Whether a way by node numbers uses a shortcut. */
export const usesShortcut = ({ ways }: CityRoadGraph, ids: readonly number[]): boolean => ways !== undefined && ids.some((id, i) => i > 0 && ways.pieces.has(roadEdgeKey(ids[i - 1], id)));
