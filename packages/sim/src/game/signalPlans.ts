import type { SignalOverride } from '@metro/content';
import { CROSSING_SPEED, KERB_M } from './crosswalks';
import { STREET_RULES } from './content/streetRules';
import { type JunctionLegRoad, MOUTH_TO_BAR_M, MOUTH_TO_STOP_M, roomToWait } from './junctions';
import type { CityRoadNode } from './cityBake';
import { approachKey, isSignalized, lastCallAt, SIGNAL_ALL_RED_SEC, SIGNAL_AMBER_SEC, SIGNAL_CYCLE_SEC, SIGNAL_GREEN_SEC, signalOffsetSec, type SignalPlan, type SignalSlot, travelAxis } from './trafficRules';

/*
 * One plan for all the lights of a crossing, worked out from its roads: which
 * ways in may have green together, in which order they get it and how long
 * everything stays red in between. Crossings so near each other that hardly
 * anyone can wait between them are one crossing with one plan.
 */

const { plan: RULES } = STREET_RULES.signals;

type Roads = ReadonlyMap<number, JunctionLegRoad[]>;
/** Over one crossing: in by the first road and out by the second (both as seen from its middle). */
interface Move {
  in: JunctionLegRoad;
  out: JunctionLegRoad;
  /** From where the driver waited to the middle of this crossing, m. */
  fromStopM: number;
  /** Some come here without having turned at the crossing before. */
  straightIn: boolean;
}
/** A road into the group and every way over it from there. */
export interface WayIn {
  road: JunctionLegRoad;
  key: number;
  moves: Move[];
}

/** Two roads nearer to straight across from each other than this face each other (the cosine of 45 degrees). */
const FACING_COS = Math.SQRT1_2;
/** Nobody turns back into a road this near to the one they came by (the cosine of 20 degrees). */
const BACK_COS = 0.94;
/** Conflicts are looked for on a circle round the crossing: a road's lane in and lane out lie this far apart on it, rad. */
const LANE_RAD = 0.001;
const CAR_M = 5;

const dot = (a: Readonly<JunctionLegRoad>, b: Readonly<JunctionLegRoad>): number => a.ux * b.ux + a.uz * b.uz;
export const leadsIn = (r: Readonly<JunctionLegRoad>): boolean => !(r.edge.oneWay && r.edge.a === r.node.id);
const leadsOut = (r: Readonly<JunctionLegRoad>): boolean => !r.edge.oneWay || r.edge.a === r.node.id;
const keyOf = (r: Readonly<JunctionLegRoad>): number => approachKey(r.to, r.node.id);
/** The same road from its other end. */
const otherEnd = (r: Readonly<JunctionLegRoad>, roads: Roads): JunctionLegRoad | undefined => roads.get(r.end)?.find((b) => b !== r && b.end === r.node.id && Math.abs(b.fullM - r.fullM) < 0.01);

/**
 * Marks the roads on which too few cars have room to wait (`joins`), and says
 * which crossings each group is made of. A group so big that somebody would
 * have to wait too long is split where there is the most room.
 */
export function crossingGroups(nodes: readonly CityRoadNode[], roads: Roads): number[][] {
  for (const legs of roads.values()) for (const r of legs) r.joins = r.noWalk = false;
  for (const [id, legs] of roads) {
    if (!isSignalized(nodes[id])) continue;
    for (const r of legs) {
      const back = r.end !== id && roads.has(r.end) && isSignalized(nodes[r.end]) ? otherEnd(r, roads) : undefined;
      if (back && r.lengthM - r.mouthM - MOUTH_TO_BAR_M < RULES.closeCars * RULES.carM) r.joins = back.joins = true;
    }
  }
  const groups: number[][] = [];
  const done = new Set<number>();
  for (const id of roads.keys()) {
    while (!done.has(id) && isSignalized(nodes[id])) {
      const group = groupAt(id, roads);
      const inside = group.length > 1 ? group.flatMap((at) => roads.get(at)!.filter((r) => r.joins && roomToWait(r))) : [];
      if (inside.length > 0 && tooSlow(group, roads)) {
        const longest = inside.reduce((a, b) => (b.lengthM - b.mouthM > a.lengthM - a.mouthM ? b : a));
        longest.joins = otherEnd(longest, roads)!.joins = false;
        continue;
      }
      for (const at of group) done.add(at);
      groups.push(group);
    }
  }
  return groups;
}

function groupAt(id: number, roads: Roads): number[] {
  const group = [id];
  for (const at of group) for (const r of roads.get(at)!) if (r.joins && !group.includes(r.end)) group.push(r.end);
  return group;
}

function tooSlow(group: readonly number[], roads: Roads): boolean {
  const ways = waysIn(group, roads);
  if (ways.length === 0) return false;
  const plan = automaticPlan(ways, roads);
  return ways.some((w) => longestRed(plan, [w.key]) > RULES.maxRedSec);
}

/** The roads that lead into a group, with every way to drive on from each. */
export function waysIn(group: readonly number[], roads: Roads): WayIn[] {
  return group.flatMap((id) =>
    roads
      .get(id)!
      .filter((r) => !r.joins && leadsIn(r))
      .map((road) => {
        const moves = new Map<string, Move>();
        const go = (from: JunctionLegRoad, fromStopM: number, straightIn: boolean, been: readonly number[]): void => {
          for (const out of roads.get(from.node.id)!) {
            if (out === from || !leadsOut(out) || dot(out, from) > BACK_COS) continue;
            const on = out.joins ? otherEnd(out, roads) : undefined;
            if (out.joins && (!on || been.includes(out.end))) continue;
            const key = `${from.node.id}:${from.to}>${out.to}`;
            const had = moves.get(key);
            moves.set(key, { in: from, out, fromStopM: Math.max(fromStopM, had?.fromStopM ?? 0), straightIn: straightIn || had?.straightIn === true });
            if (on) go(on, fromStopM + out.fullM, dot(out, from) < -FACING_COS, [...been, out.end]);
          }
        };
        go(road, road.mouthM + MOUTH_TO_STOP_M, true, [id]);
        return { road, key: keyOf(road), moves: [...moves.values()] };
      }),
  );
}

/** Whether two ways over the same crossing cross or merge. Those who face each other sort it out as everywhere. */
function clash(a: Readonly<Move>, b: Readonly<Move>): boolean {
  if (a.in.node !== b.in.node || a.in === b.in || dot(a.in, b.in) < -FACING_COS) return false;
  if (a.out === b.out) return true;
  // Round the crossing from a's lane in: does b start on one side of a's way and end on the other?
  const zero = Math.atan2(a.in.uz, a.in.ux);
  const round = (r: JunctionLegRoad, lane: number): number => (Math.atan2(r.uz, r.ux) - zero + lane + 4 * Math.PI) % (2 * Math.PI);
  const end = round(a.out, LANE_RAD);
  return round(b.in, -LANE_RAD) < end !== round(b.out, LANE_RAD) < end;
}

/** Whether no car has room to stand between these two crossings: they are one to the eye as well. */
function touching(a: number, b: number, roads: Roads): boolean {
  const seen = [a];
  for (const at of seen) for (const r of roads.get(at)!) if (r.joins && !roomToWait(r) && !seen.includes(r.end)) seen.push(r.end);
  return seen.includes(b);
}

/** Seconds of red needed from the one's last car to the other's first; null when they never meet. */
function conflictSec(a: WayIn, b: WayIn, roads: Roads): number | null {
  // The two halves of a divided street face each other too.
  if (dot(a.road, b.road) < -FACING_COS && a.road.node !== b.road.node && touching(a.road.node.id, b.road.node.id, roads)) return null;
  let need: number | null = null;
  for (const m of a.moves) {
    for (const n of b.moves) {
      if (clash(m, n)) need = Math.max(need ?? 0, SIGNAL_ALL_RED_SEC, (m.fromStopM + CAR_M) / RULES.clearMs - n.fromStopM / RULES.startMs);
    }
  }
  return need;
}

/** `[a][b]`: the red pause from a to b in seconds, null where they may go together. */
export function conflictsOf(ways: readonly WayIn[], roads: Roads): (number | null)[][] {
  const out = ways.map((a) => ways.map((b) => (a === b ? null : conflictSec(a, b, roads))));
  // Who may not go with whom counts both ways.
  for (let i = 0; i < ways.length; i++) for (let j = 0; j < ways.length; j++) if (out[i][j] === null && out[j][i] !== null) out[i][j] = SIGNAL_ALL_RED_SEC;
  return out;
}

type Conflicts = readonly (readonly (number | null)[])[];
const fits = (way: number, phase: readonly number[], conflicts: Conflicts): boolean => phase.every((w) => conflicts[w][way] === null);

/** As few phases as it takes, on top of those already given. */
function sharePhases(count: number, conflicts: Conflicts, given: readonly (readonly number[])[] = []): number[][] {
  let best: number[][] | null = null;
  const phases = given.map((p) => [...p]);
  const left = Array.from({ length: count }, (_, i) => i).filter((i) => !given.some((p) => p.includes(i)));
  // More roads than this only come up on an imported map: there the first way that works will do.
  const many = left.length > 14;
  const place = (k: number): void => {
    if (many && best) return;
    if (best && phases.length >= best.length) return;
    if (k === left.length) {
      best = phases.map((p) => [...p]);
      return;
    }
    for (const p of phases) {
      if (!fits(left[k], p, conflicts)) continue;
      p.push(left[k]);
      place(k + 1);
      p.pop();
    }
    phases.push([left[k]]);
    place(k + 1);
    phases.pop();
  };
  place(0);
  return best!;
}

type Clear = SignalPlan['clearSec'];

/** The order in which the phases lose the least time to red pauses, the main one first. */
function quickestOrder(n: number, clearSec: Clear): number[] {
  const all = Array.from({ length: n }, (_, i) => i);
  if (n < 4 || n > 6) return all;
  let best = all;
  let least = Infinity;
  const go = (order: number[], sum: number): void => {
    const last = order[order.length - 1];
    if (order.length === n) {
      if (sum + clearSec[last][0] < least - 1e-9) [best, least] = [order, sum + clearSec[last][0]];
      return;
    }
    for (const p of all) if (!order.includes(p)) go([...order, p], sum + clearSec[last][p]);
  };
  go([0], 0);
  return best;
}

/** The orders to try, the best first: with three phases the main one comes twice, or its street would wait long. The last always has room for all. */
function ordersOf(n: number, clearSec: Clear): { order: number[]; cycles: number }[] {
  const order = quickestOrder(n, clearSec);
  if (n <= 2) return [1, 2, 3, 4].map((cycles) => ({ order, cycles }));
  const needSec = order.reduce((sum, p, i) => sum + clearSec[p][order[(i + 1) % n]] + SIGNAL_AMBER_SEC + RULES.minGreenSec, 0);
  const most = Math.max(2, Math.ceil(needSec / SIGNAL_CYCLE_SEC));
  return [...(n === 3 ? [[0, 1, 0, 2]] : []).map((o) => ({ order: o, cycles: 2 })), ...Array.from({ length: most - 1 }, (_, i) => ({ order, cycles: i + 2 }))];
}

/** Fits an order of phases into the shared cycle or a multiple of it; null when that leaves too little green. `greens` has a length for some of the turns. */
function timeSlots(order: readonly number[], cycles: number, clearSec: Clear, share: readonly number[], greens: readonly (number | undefined)[] = []): SignalSlot[] | null {
  if (order.length === 1) return [{ phase: 0, at: 0, greenSec: greens[0] ?? SIGNAL_GREEN_SEC }];
  const pauses = order.map((p, i) => clearSec[p][order[(i + 1) % order.length]]);
  const least = order.map((_, i) => greens[i] ?? RULES.minGreenSec);
  const rest = SIGNAL_CYCLE_SEC * cycles - pauses.reduce((sum, s) => sum + s + SIGNAL_AMBER_SEC, 0) - least.reduce((sum, g) => sum + g, 0);
  if (rest < 0) return null;
  // What is left over goes to those without a length of their own, by how much road they have; else to all.
  const free = order.some((_, i) => greens[i] === undefined) ? order.map((p, i) => (greens[i] === undefined ? share[p] : 0)) : order.map(() => 1);
  const parts = free.reduce((sum, f) => sum + f, 0);
  let at = 0;
  return order.map((phase, i) => {
    const greenSec = least[i] + (rest * free[i]) / parts;
    const slot: SignalSlot = { phase, at, greenSec, ...(greens[i] !== undefined && { leastSec: greens[i] }) };
    at += greenSec + SIGNAL_AMBER_SEC + pauses[i];
    return slot;
  });
}

/** Something wrong with a plan, and at which of its turns (`SignalPlan.slots`) if it is one of them. */
export interface SignalFault {
  turn?: number;
  text: string;
}
type NameOf = (way: Readonly<WayIn>) => string;
const byPlace: NameOf = ({ road }) => `the road from (${Math.round(road.node.x + road.ux * 20)}, ${Math.round(road.node.z + road.uz * 20)})`;

/** What is wrong with a plan, as the conflict monitor in a real cabinet would find it: empty when it is safe. */
export function planFaults(plan: Readonly<SignalPlan>, ways: readonly WayIn[], conflicts: Conflicts, name: NameOf = byPlace): SignalFault[] {
  const faults: SignalFault[] = [];
  ways.forEach((a, i) => {
    const mine = plan.slots.filter((s) => s.phase === plan.phaseOf[a.key]);
    if (mine.length === 0) faults.push({ text: `${name(a)} never gets green` });
    ways.forEach((b, j) => {
      const pause = conflicts[i][j];
      if (pause === null) return;
      for (const s of mine) {
        plan.slots.forEach((o, turn) => {
          if (o.phase !== plan.phaseOf[b.key]) return;
          const later = (o.at - s.at + plan.cycleSec) % plan.cycleSec;
          if (later < s.greenSec + SIGNAL_AMBER_SEC + pause - 0.001) faults.push({ turn, text: `${name(b)} gets green before ${name(a)} is clear` });
        });
      }
    });
  });
  return faults;
}

/** The plan with these phases in this order; null when they do not fit into so many of the shared cycle. */
function layOut(ways: readonly WayIn[], phases: readonly (readonly number[])[], order: readonly number[], cycles: number, clearSec: Clear, own?: { greens: readonly (number | undefined)[]; startSec: number }): SignalPlan | null {
  // Two phases share alike, as everywhere; of more, the small ones take little.
  const share = phases.map((p) => (phases.length > 2 ? p.reduce((sum, i) => sum + ways[i].road.edge.halfWidth, 0) : 1));
  const slots = timeSlots(order, cycles, clearSec, share, own?.greens);
  if (!slots) return null;
  // The first phase starts when the wave along its street comes by.
  const lead = ways[phases[order[0]][0]].road;
  const cross = travelAxis(lead.ux, lead.uz, lead.node.axisRad ?? 0) === 'ns' ? 0 : SIGNAL_CYCLE_SEC / 2;
  const phaseOf = Object.fromEntries(phases.flatMap((p, k) => p.map((i) => [ways[i].key, k])));
  return { cycleSec: SIGNAL_CYCLE_SEC * cycles, offsetSec: signalOffsetSec(lead.node) + cross - (own?.startSec ?? 0), slots, phaseOf, clearSec, ...(own && { own: true as const }) };
}

const clearTimes = (phases: readonly (readonly number[])[], conflicts: Conflicts): Clear =>
  phases.map((p) => phases.map((q) => Math.max(SIGNAL_ALL_RED_SEC, ...p.flatMap((i) => q.map((j) => conflicts[i][j] ?? 0)))));

/** A phase that comes twice still has to leave people time to cross its roads: those where it does not. */
function rushed(plan: Readonly<SignalPlan>, ways: readonly WayIn[]): WayIn[] {
  return ways.filter((w) => plan.slots.filter((s) => s.phase === plan.phaseOf[w.key]).length > 1 && longestRed(plan, [w.key]) < crossingSec(w.road));
}

/** The plan worked out for a group. */
export function automaticPlan(ways: readonly WayIn[], roads: Roads): SignalPlan {
  const conflicts = conflictsOf(ways, roads);
  const phases = sharePhases(ways.length, conflicts);
  // The widest street leads, its widest road first.
  const width = (p: readonly number[]): number => p.reduce((sum, i) => sum + ways[i].road.edge.halfWidth, 0);
  for (const p of phases) p.sort((i, j) => ways[j].road.edge.halfWidth - ways[i].road.edge.halfWidth);
  phases.sort((p, q) => width(q) - width(p));
  const clearSec = clearTimes(phases, conflicts);
  for (const { order, cycles } of ordersOf(phases.length, clearSec)) {
    const plan = layOut(ways, phases, order, cycles, clearSec);
    if (plan && rushed(plan, ways).length === 0 && planFaults(plan, ways, conflicts).length === 0) return plan;
  }
  // Each phase has room in a cycle this long, so this is a mistake in the code.
  throw new Error(`no safe plan for the lights at (${ways[0].road.node.x}, ${ways[0].road.node.z})`);
}

/** The shared cycle so many times over is the longest a plan of a level's own may take. */
const MOST_CYCLES = 4;

/**
 * The plan a level wants for a group, and all that is wrong with it: it holds
 * only without faults. With faults there may still be a plan, to show what
 * they are about.
 */
export function ownPlan(ways: readonly WayIn[], roads: Roads, own: Readonly<SignalOverride>, name: NameOf = byPlace): { plan: SignalPlan | null; faults: SignalFault[] } {
  const conflicts = conflictsOf(ways, roads);
  const faults: SignalFault[] = [];
  const given: number[][] = [];
  /** The phase of each turn. The same roads once more are the same phase again. */
  const order: number[] = [];
  own.phases.forEach((p, turn) => {
    const mine = p.roads.map((at) => nearestWay(ways, at));
    const same = given.findIndex((g) => g.length === mine.length && g.every((w) => mine.includes(w)));
    if (new Set(mine).size < mine.length) faults.push({ turn, text: 'two places name the same road' });
    else if (same < 0 && mine.some((w) => given.some((g) => g.includes(w)))) faults.push({ turn, text: 'a road is in two different phases' });
    const crossing = mine.find((w) => !fits(w, mine.filter((o) => o !== w), conflicts));
    if (crossing !== undefined) faults.push({ turn, text: `roads that cross each other have green together: ${name(ways[crossing])} and ${name(ways[mine.find((o) => conflicts[o][crossing] !== null)!])}` });
    if (p.greenSec !== undefined && p.greenSec < RULES.minGreenSec) faults.push({ turn, text: `green has to last at least ${RULES.minGreenSec} s` });
    order.push(same < 0 ? given.push(mine) - 1 : same);
  });
  if (faults.length > 0) return { plan: null, faults };
  const phases = sharePhases(ways.length, conflicts, given);
  for (let p = given.length; p < phases.length; p++) order.push(p);
  const clearSec = clearTimes(phases, conflicts);
  const wanted = { greens: order.map((_, i) => own.phases[i]?.greenSec), startSec: own.startSec ?? 0 };
  let first: { plan: SignalPlan; faults: SignalFault[] } | null = null;
  for (let cycles = 1; cycles <= MOST_CYCLES; cycles++) {
    const plan = layOut(ways, phases, order, cycles, clearSec, wanted);
    if (!plan) continue;
    const wrong = [...planFaults(plan, ways, conflicts, name), ...hardships(plan, ways, roads, name)];
    if (wrong.length === 0) return { plan, faults: [] };
    first ??= { plan, faults: wrong };
  }
  return first ?? { plan: null, faults: [{ text: `the phases do not fit into the shared cycle, not even ${MOST_CYCLES} times over (${SIGNAL_CYCLE_SEC * MOST_CYCLES} s)` }] };
}

/** Safe, but nobody should have to live with it: drivers who wait too long, people who cannot get across. */
function hardships(plan: Readonly<SignalPlan>, ways: readonly WayIn[], roads: Roads, name: NameOf): SignalFault[] {
  const turnOf = (w: WayIn): number => plan.slots.findIndex((s) => s.phase === plan.phaseOf[w.key]);
  const out = rushed(plan, ways).map((w) => ({ turn: turnOf(w), text: `people have no time to cross ${name(w)} between its two greens` }));
  const waits = ways.filter((w) => longestRed(plan, [w.key]) > RULES.maxRedSec + 0.001);
  if (waits.length === 0) return out;
  // Where so many roads meet that it takes longer anyway, that is the limit.
  const usual = automaticPlan(ways, roads);
  const mostSec = Math.max(RULES.maxRedSec, ...ways.map((w) => longestRed(usual, [w.key])));
  for (const w of waits) {
    const redSec = longestRed(plan, [w.key]);
    if (redSec > mostSec + 0.001) out.push({ turn: turnOf(w), text: `${name(w)} waits ${Math.round(redSec)} s for green, and ${Math.round(mostSec)} s is the most` });
  }
  return out;
}

/** The plan for one group; `own` is what a level wants there, `faults` says why it could not be had. */
function planGroup(ways: readonly WayIn[], roads: Roads, own: SignalOverride | undefined, faults: string[]): SignalPlan {
  if (own) {
    const { plan, faults: wrong } = ownPlan(ways, roads, own);
    if (plan && wrong.length === 0) return plan;
    faults.push(...wrong.map((f) => `lights at (${own.at.x}, ${own.at.z}): ${f.text}`));
  }
  return automaticPlan(ways, roads);
}

/** The way in that a place on the map lies on, or nearest to. */
export function nearestWay(ways: readonly WayIn[], at: Readonly<{ x: number; z: number }>): number {
  const away = ways.map(({ road }) => {
    const m = Math.max(0, Math.min(road.fullM, (at.x - road.node.x) * road.ux + (at.z - road.node.z) * road.uz));
    return Math.hypot(road.node.x + road.ux * m - at.x, road.node.z + road.uz * m - at.z);
  });
  return away.indexOf(Math.min(...away));
}

/** The group whose crossing a level means by a place, or -1 when none is near. */
export function groupNear(nodes: readonly CityRoadNode[], groups: readonly (readonly number[])[], at: Readonly<{ x: number; z: number }>): number {
  const near = groups.map((g) => Math.min(...g.map((id) => Math.hypot(nodes[id].x - at.x, nodes[id].z - at.z))));
  const best = Math.min(...near);
  return best > RULES.nearM ? -1 : near.indexOf(best);
}

/** Gives every crossing with lights its plan. Returns what could not be done as a level asked for it. */
export function planSignals(nodes: readonly CityRoadNode[], roads: Roads, own: readonly SignalOverride[] = []): string[] {
  const faults: string[] = [];
  const groups = crossingGroups(nodes, roads);
  const wanted = new Map<number[], SignalOverride>();
  for (const o of own) {
    const at = groupNear(nodes, groups, o.at);
    if (at < 0) faults.push(`lights at (${o.at.x}, ${o.at.z}): there is no crossing with lights here`);
    else wanted.set(groups[at], o);
  }
  for (const group of groups) {
    const ways = waysIn(group, roads);
    for (const id of group) delete nodes[id].signals;
    if (ways.length === 0) continue;
    const plan = planGroup(ways, roads, wanted.get(group), faults);
    for (const id of group) nodes[id].signals = plan;
    for (const id of group) {
      for (const road of roads.get(id)!) {
        road.walkStops = whoStopsForPeople(road, ways, plan);
      }
    }
    for (const id of group) {
      for (const road of roads.get(id)!) {
        const back = road.joins && id < road.end ? otherEnd(road, roads) : undefined;
        // One crossing over a road inside is enough: where people get the longer red.
        if (back) (longestRed(plan, road.walkStops!) < longestRed(plan, back.walkStops!) ? road : back).noWalk = true;
      }
    }
  }
  return faults;
}

/** How long people need to cross this road, s. */
const crossingSec = (road: Readonly<JunctionLegRoad>): number => ((road.edge.halfWidth + KERB_M) * 2) / CROSSING_SPEED;

/** The ways in that have to be red before people cross this road. All others that drive over it brake for them. */
function whoStopsForPeople(road: Readonly<JunctionLegRoad>, ways: readonly WayIn[], plan: Readonly<SignalPlan>): number[] {
  const over = (which: (m: Move) => boolean): number[] => ways.filter((w) => w.moves.some((m) => (m.in === road || m.out === road) && which(m))).map((w) => w.key);
  // Those who have just turned look out for people anyway.
  const straight = over((m) => m.straightIn && (m.in === road || dot(m.in, m.out) < -FACING_COS));
  const all = over(() => true);
  const first = (keys: readonly number[]): number[] => keys.filter((k) => plan.phaseOf[k] === plan.phaseOf[keys[0]]);
  const choices = [straight, over((m) => m.in === road && m.straightIn), first(straight), first(all)].filter((keys) => keys.length > 0);
  const needSec = crossingSec(road);
  // Better before a few drivers who have green than never.
  return choices.find((keys) => longestRed(plan, keys) >= needSec) ?? choices[choices.length - 1] ?? [];
}

/** The longest time in a cycle that all of these ways have red, s. */
export function longestRed(plan: Readonly<SignalPlan>, keys: readonly number[]): number {
  const phases = new Set(keys.map((k) => plan.phaseOf[k]));
  const open = plan.slots.filter((s) => phases.has(s.phase));
  if (open.length === 0) return plan.cycleSec;
  return Math.max(...open.map((s, i) => (open[(i + 1) % open.length].at - s.at + (i + 1 === open.length ? plan.cycleSec : 0)) - s.greenSec - SIGNAL_AMBER_SEC));
}

/** The turns round a time, in order and on the game's clock: those that ran, the one that runs, those to come. */
export function turnsRound(plan: Readonly<SignalPlan>, t: number): SignalSlot[] {
  const start = t - (((t + plan.offsetSec) % plan.cycleSec) + plan.cycleSec) % plan.cycleSec;
  const call = lastCallAt(plan, t);
  const planned = [-1, 0, 1, 2, 3].flatMap((k) => plan.slots.map((s) => ({ ...s, at: start + k * plan.cycleSec + s.at })));
  return call ? [...call.runs, ...planned.filter((s) => s.at >= call.untilSec - 1e-6)] : planned;
}

/**
 * The same plan with green for one road as soon as it is safe: the phase that
 * runs ends as always (amber, red), the road gets its green, and then the plan
 * goes on where it would have been by then. Its own turn, if that would come
 * next, is part of this green.
 */
export function withGreenNow(plan: Readonly<SignalPlan>, key: number, t: number): SignalPlan {
  const phase = plan.phaseOf[key];
  const runs = turnsRound(plan, t);
  const past = runs.filter((r) => r.at <= t);
  const now = past[past.length - 1];
  if (phase === undefined || plan.slots.every((s) => s.phase === phase)) return { ...plan };
  // Green already: it stays so for long enough.
  const has = now.phase === phase && t < now.at + now.greenSec;
  const ran = has ? past.slice(0, -1) : [...past.slice(0, -1), { ...now, greenSec: Math.min(now.greenSec, t - now.at) }];
  const kept = ran.filter((r, i) => i >= ran.length - 3 || !ran.slice(i + 1).some((o) => o.phase === r.phase));
  const over = (r: SignalSlot): number => r.at + r.greenSec + SIGNAL_AMBER_SEC;
  const at = has ? now.at : Math.max(t, ...kept.map((r) => over(r) + plan.clearSec[r.phase][phase]));
  // A length that a level has set goes with it.
  const { leastSec } = has ? now : runs.find((r) => r.at > t && r.phase === phase)!;
  const endSec = Math.max(at + (leastSec ?? RULES.minGreenSec), t + RULES.minGreenSec);
  const next = runs.find((r) => r.phase !== phase && r.at >= endSec + SIGNAL_AMBER_SEC + plan.clearSec[phase][r.phase] - 1e-6)!;
  const called: SignalSlot = { phase, at, greenSec: next.at - plan.clearSec[phase][next.phase] - SIGNAL_AMBER_SEC - at, ...(leastSec !== undefined && { leastSec }) };
  return { ...plan, call: { fromSec: t, untilSec: next.at, runs: [...kept, called], ...(plan.call && { before: plan.call }) } };
}
