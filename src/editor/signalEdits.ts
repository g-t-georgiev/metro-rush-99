import type { SignalOverride } from '@metro/content';
import type { CityBake, CityRoadNode } from '@metro/sim/game/cityBake';
import { type JunctionLegRoad, junctionRoads } from '@metro/sim/game/junctions';
import { automaticPlan, conflictsOf, crossingGroups, groupNear, nearestWay, ownPlan, type SignalFault, type WayIn, waysIn } from '@metro/sim/game/signalPlans';
import type { SignalPlan } from '@metro/sim/game/trafficRules';
import type { EditResult, LevelDoc } from './levelEdits';

/*
 * Edits on the traffic lights of a crossing. The user decides which roads go
 * when and for how long; the game's own planner (`signalPlans.ts`) works out
 * the rest and says what is wrong. Only what differs from the plan it would
 * make by itself is written to the level.
 */

/** A crossing with lights, or a few so close together that they share one plan. */
export interface LightCrossing {
  nodes: CityRoadNode[];
  legs: ReadonlyMap<number, JunctionLegRoad[]>;
  ways: WayIn[];
  /** A letter for each road in, clockwise from the north. */
  letters: string[];
  conflicts: (number | null)[][];
  /** Which of the level's own plans mean this crossing; the last one counts. */
  ownAt: number[];
  own?: SignalOverride;
}

/** One turn in the cycle: these roads (places in `ways`) have green together. The same roads may get another turn. */
export interface LightTurn {
  roads: number[];
  /** Left out: a share of what is left of the cycle. */
  greenSec?: number;
}

/** What a list of turns comes to. It holds only without faults. */
export interface LightPlan {
  own: SignalOverride;
  plan: SignalPlan | null;
  faults: SignalFault[];
  /** It is just what the game does by itself. */
  automatic: boolean;
}

const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];

/** Which side of the map a road comes from. North is up on the plan (-z). */
export const sideOf = ({ road }: WayIn): string => COMPASS[(Math.round(Math.atan2(road.ux, -road.uz) / (Math.PI / 4)) + 8) % 8];
export const roadName = (c: LightCrossing, way: number): string => `road ${c.letters[way]} (from the ${sideOf(c.ways[way])})`;

/** Every crossing with lights of a level, as the bake has them. */
export function lightCrossings(doc: LevelDoc, bake: CityBake): LightCrossing[] {
  const { nodes, edges } = bake.roadGraph;
  const legs = junctionRoads(nodes, edges!);
  const groups = crossingGroups(nodes, legs);
  const out = groups.map((group): LightCrossing => {
    const ways = waysIn(group, legs);
    const mine = group.map((id) => nodes[id]);
    const mid = { x: mine.reduce((sum, n) => sum + n.x, 0) / mine.length, z: mine.reduce((sum, n) => sum + n.z, 0) / mine.length };
    const round = ways.map(({ road: r }) => (Math.atan2(r.node.x + r.ux * 30 - mid.x, -(r.node.z + r.uz * 30 - mid.z)) + 2 * Math.PI + 0.2) % (2 * Math.PI));
    const order = [...ways.keys()].sort((a, b) => round[a] - round[b]);
    return { nodes: mine, legs, ways, letters: ways.map((_, i) => String.fromCharCode(65 + order.indexOf(i))), conflicts: conflictsOf(ways, legs), ownAt: [] };
  });
  doc.signals?.forEach((own, i) => {
    const c = out[groupNear(nodes, groups, own.at)];
    if (!c) return;
    c.ownAt.push(i);
    c.own = own;
  });
  return out.filter((c) => c.ways.length > 0);
}

/** The crossing whose middle is nearest to a place, no further than `reachM`. */
export function crossingAt(crossings: readonly LightCrossing[], x: number, z: number, reachM: number): LightCrossing | null {
  let best: LightCrossing | null = null;
  let least = reachM;
  for (const c of crossings) {
    for (const n of c.nodes) {
      const m = Math.hypot(n.x - x, n.z - z);
      if (m <= least) [best, least] = [c, m];
    }
  }
  return best;
}

/** The widest road leads, as in the plans the game makes. */
const inOrder = (c: LightCrossing, roads: readonly number[]): number[] => [...roads].sort((a, b) => c.ways[b].road.edge.halfWidth - c.ways[a].road.edge.halfWidth || a - b);
export const sameRoads = (a: Readonly<LightTurn>, b: Readonly<LightTurn>): boolean => a.roads.length === b.roads.length && a.roads.every((r) => b.roads.includes(r));

function turnsOfPlan(c: LightCrossing, plan: SignalPlan, greens: readonly (number | undefined)[] = []): LightTurn[] {
  return plan.slots.map((s, i) => ({
    roads: inOrder(c, [...c.ways.keys()].filter((w) => plan.phaseOf[c.ways[w].key] === s.phase)),
    ...(greens[i] !== undefined && { greenSec: greens[i] }),
  }));
}

export const automaticTurns = (c: LightCrossing): LightTurn[] => turnsOfPlan(c, automaticPlan(c.ways, c.legs));

/** The turns as the level has them, also those of a plan that the game has to refuse. */
export function turnsNow(c: LightCrossing): LightTurn[] {
  if (!c.own) return automaticTurns(c);
  const { plan } = ownPlan(c.ways, c.legs, c.own);
  if (plan) return turnsOfPlan(c, plan, c.own.phases.map((p) => p.greenSec));
  const written = c.own.phases.map(({ roads, greenSec }): LightTurn => ({ roads: inOrder(c, [...new Set(roads.map((at) => nearestWay(c.ways, at)))]), ...(greenSec !== undefined && { greenSec }) }));
  const left = [...c.ways.keys()].filter((w) => !written.some((t) => t.roads.includes(w)));
  return [...written, ...left.map((w) => ({ roads: [w] }))];
}

/** A place on a road that no other road is as near to, so that it still means this one when the file is read. */
function placeOn(c: LightCrossing, way: number): { x: number; z: number } {
  const { road } = c.ways[way];
  const places = [25, 15, 40, 8].map((m) => {
    const out = Math.min(m, road.fullM);
    return { x: Math.round((road.node.x + road.ux * out) * 10) / 10, z: Math.round((road.node.z + road.uz * out) * 10) / 10 };
  });
  return places.find((at) => nearestWay(c.ways, at) === way) ?? places[0];
}

const round = (n: number): number => Math.round(n * 1000) / 1000;
/** Two plans that show the same lights at any time look the same here. */
const looks = (plan: SignalPlan): string =>
  JSON.stringify([
    plan.cycleSec,
    round(plan.offsetSec),
    plan.slots.map((s) => [round(s.at), round(s.greenSec), s.leastSec ?? 0, Object.keys(plan.phaseOf).filter((k) => plan.phaseOf[Number(k)] === s.phase).sort()]),
  ]);

/** Works out what these turns come to, as the game will. */
export function lightPlan(c: LightCrossing, turns: readonly LightTurn[]): LightPlan {
  const [mid] = c.nodes;
  const own: SignalOverride = {
    ...c.own,
    at: c.own?.at ?? { x: Math.round(mid.x * 10) / 10, z: Math.round(mid.z * 10) / 10 },
    phases: turns.map(({ roads, greenSec }) => ({ roads: roads.map((w) => placeOn(c, w)), ...(greenSec !== undefined && { greenSec }) })),
  };
  const { plan, faults } = ownPlan(c.ways, c.legs, own, (w) => roadName(c, c.ways.findIndex((o) => o.key === w.key)));
  return { own, plan, faults, automatic: plan !== null && faults.length === 0 && looks(plan) === looks(automaticPlan(c.ways, c.legs)) };
}

/** Takes out turns nobody is left in, and makes one of two of the same roads in a row. */
function tidy(turns: readonly LightTurn[]): LightTurn[] {
  const out: LightTurn[] = [];
  for (const t of turns) if (t.roads.length > 0 && !(out.length > 0 && sameRoads(out[out.length - 1], t))) out.push(t);
  while (out.length > 1 && sameRoads(out[0], out[out.length - 1])) out.pop();
  return out;
}

/**
 * Gives a road green with the roads of another turn, or, with `null`, a turn
 * of its own at the end. Whoever crosses it there has to leave: into the
 * place it came from if they fit, else into the first turn they do.
 */
export function moveRoad(c: LightCrossing, turns: readonly LightTurn[], road: number, to: number | null): LightTurn[] {
  const from = turns.find((t) => t.roads.includes(road));
  const target = to === null ? undefined : turns[to];
  if (!from || target === from || (target && sameRoads(target, from)) || (!target && from.roads.length === 1)) return [...turns];
  // One list per phase: a phase that comes twice changes in both places.
  const phases: number[][] = [];
  const phaseOf = turns.map((t) => {
    const had = turns.findIndex((o) => sameRoads(o, t));
    if (turns[had] === t) return phases.push([...t.roads]) - 1;
    return phases.findIndex((p) => sameRoads({ roads: p }, t));
  });
  const old = phases[phaseOf[turns.indexOf(from)]];
  old.splice(old.indexOf(road), 1);
  const order = [...phaseOf];
  const add = (roads: number[]): void => {
    order.push(phases.push(roads) - 1);
  };
  if (!target) add([road]);
  else {
    const mine = phases[phaseOf[to!]];
    const out = mine.filter((w) => c.conflicts[w][road] !== null);
    mine.splice(0, mine.length, ...mine.filter((w) => !out.includes(w)), road);
    for (const w of out) {
      const place = [old, ...phases].find((p) => p !== mine && p.every((o) => c.conflicts[o][w] === null));
      if (place) place.push(w);
      else add([w]);
    }
  }
  return tidy(order.map((p, i) => ({ ...turns[i], roads: inOrder(c, phases[p]) })));
}

/** Puts one turn in another place of the order. */
export function moveTurn(turns: readonly LightTurn[], from: number, to: number): LightTurn[] {
  if (!turns[from] || !turns[to] || from === to) return [...turns];
  const next = turns.filter((_, i) => i !== from);
  next.splice(to, 0, turns[from]);
  return tidy(next);
}

/**
 * Sets how long a turn has green, or with `undefined` leaves it to the game.
 * The cycle is as long as all others, so one turn has to take what is left:
 * once every one has a length, the turn after this one gives up its own.
 */
export function setGreen(turns: readonly LightTurn[], i: number, greenSec: number | undefined): LightTurn[] {
  const free = (t: LightTurn): LightTurn => ({ roads: t.roads });
  const next = turns.map((t, k) => (k !== i ? t : greenSec === undefined ? free(t) : { ...t, greenSec }));
  if (next.length > 1 && next.every((t) => t.greenSec !== undefined)) {
    const after = (i + 1) % next.length;
    next[after] = free(next[after]);
  }
  return next;
}

/** Writes a crossing's turns to the level, or nothing at all where they are what the game does anyway. */
export function setLights(doc: LevelDoc, c: LightCrossing, turns: readonly LightTurn[]): EditResult {
  const { own, faults, automatic } = lightPlan(c, turns);
  if (faults.length > 0) return { ok: false, error: `Lights not changed: ${faults[0].text}` };
  return automatic ? clearLights(doc, c) : { ok: true, doc: withSignals(doc, c, [own]) };
}

/** Back to the plan the game makes by itself. */
export function clearLights(doc: LevelDoc, c: LightCrossing): EditResult {
  return { ok: true, doc: c.ownAt.length === 0 ? doc : withSignals(doc, c, []) };
}

function withSignals(doc: LevelDoc, c: LightCrossing, mine: SignalOverride[]): LevelDoc {
  const at = c.ownAt[0] ?? doc.signals?.length ?? 0;
  const all = doc.signals ?? [];
  const signals = [...all.slice(0, at), ...mine, ...all.slice(at).filter((_, i) => !c.ownAt.includes(at + i))];
  const { signals: _, ...rest } = doc;
  return signals.length > 0 ? { ...doc, signals } : rest;
}
