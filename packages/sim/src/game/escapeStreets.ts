import type { PoliceTuning } from '@metro/content';
import type { CityRoadNode } from './cityBake';

/** A way out of a junction by which the player got away from the police: from node `at` toward its neighbor `to`. */
export interface EscapeExit {
  readonly at: number;
  readonly to: number;
  /** How often it was; older escapes count for less. */
  readonly times: number;
}

/** One the player has just taken, and when. */
export interface TakenExit {
  readonly at: number;
  readonly to: number;
  readonly sec: number;
}

type Nodes = readonly CityRoadNode[];

/** A street is drawn in at most this many pieces between two junctions, or it is left alone. */
const MOST_PIECES = 60;
/** One that counts for less than this is forgotten. */
const LEAST_TIMES = 0.2;
/** No turn much sharper than a right angle: its cops would take a player still on the way there for one who drives off. */
const SHARPEST_DOT = -0.1;

/** The other end of a piece of street that just goes on; undefined at a junction or a dead end. */
function onward(nodes: Nodes, from: number, at: number): number | undefined {
  const { neighbors } = nodes[at];
  return neighbors.length === 2 ? neighbors.find((k) => k !== from) : undefined;
}

/** By which exit of which junction one came onto the piece from `from` to `to`; null where the street begins at no junction. */
export function exitBehind(nodes: Nodes, from: number, to: number): { at: number; to: number } | null {
  for (let i = 0; i < MOST_PIECES; i++) {
    if (nodes[from].neighbors.length > 2) return { at: from, to };
    const before = onward(nodes, to, from);
    if (before === undefined) return null;
    to = from;
    from = before;
  }
  return null;
}

/** The node where the street that leaves `at` toward `to` ends: the next junction, or a dead end. */
export function streetEnd(nodes: Nodes, at: number, to: number): number {
  for (let i = 0; i < MOST_PIECES; i++) {
    const next = onward(nodes, at, to);
    if (next === undefined) break;
    at = to;
    to = next;
  }
  return to;
}

/** What the police know after one more escape by `taken`: the exits used most, the latest counting most. A new list; the old one stays as it is. */
export function learnExits(known: readonly EscapeExit[], taken: readonly TakenExit[], { streets, fade }: Readonly<PoliceTuning['learn']>): readonly EscapeExit[] {
  const all = known.map((e) => ({ ...e, times: e.times * fade }));
  const seen = new Set<string>();
  for (const { at, to } of taken) {
    const key = `${at}:${to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const old = all.find((e) => e.at === at && e.to === to);
    if (old) old.times += 1;
    else all.push({ at, to, times: 1 });
  }
  return all
    .filter((e) => e.times >= LEAST_TIMES)
    .sort((a, b) => b.times - a.times)
    .slice(0, streets);
}

/** The exit of junction `at` they know the player by, for one who comes from `from`; null if there is none. */
export function knownExit(nodes: Nodes, known: readonly EscapeExit[], from: number, at: number): EscapeExit | null {
  const [A, J] = [nodes[from], nodes[at]];
  let best: EscapeExit | null = null;
  for (const e of known) {
    if (e.at !== at || e.to === from || (best && best.times >= e.times)) continue;
    const B = nodes[e.to];
    const [ux, uz, vx, vz] = [J.x - A.x, J.z - A.z, B.x - J.x, B.z - J.z];
    if (ux * vx + uz * vz < SHARPEST_DOT * Math.hypot(ux, uz) * Math.hypot(vx, vz)) continue;
    best = e;
  }
  return best;
}

/** How likely the police count on it, 0..1. */
export function trustIn(exit: EscapeExit, { trustPerTime }: Readonly<PoliceTuning['learn']>): number {
  return Math.min(1, exit.times * trustPerTime);
}
