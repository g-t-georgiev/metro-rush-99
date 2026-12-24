import type { CityRoadNode } from './cityBake';
import { insideOutline, type PadOutline } from './padOutline';
import { type CityRoadEdge, nodeY } from './roadNetwork';

/*
 * The shape of a raised road between two nodes. Where one simply runs on into
 * the next (no junction), both end on the same mitred line and are equally wide
 * there, so a run of them is one band without corners that stick out. The deck,
 * its rails and the walls below, drawn and solid, all follow this shape.
 */

/** Where a road narrows, each side comes in by one metre in this many. */
export const NARROWING = 4;
/** A sharper turn than this (cosine of the angle between the two roads) is a corner with a slab of its own. */
const MITRE_FROM_COS = -Math.cos((75 * Math.PI) / 180);
/** The slanted end takes up at most this share of a road. */
const MITRE_SHARE = 0.45;
const SECTION_GAP_M = 0.1;

interface RibbonSection {
  /** Share of the way from the road's start to its end. */
  t: number;
  along: number;
  /** Half the width there. */
  half: number;
  /** Metres further along per metre to the right: 0 where the section is square. */
  slant: number;
  y: number;
}

export interface DeckRibbon {
  edge: CityRoadEdge;
  length: number;
  /** The start of its middle line, the way along it and the way to its right. */
  x: number;
  z: number;
  ux: number;
  uz: number;
  rx: number;
  rz: number;
  sections: readonly RibbonSection[];
  /** Whether it runs on into the next raised road at its start and at its end. */
  joined: readonly [boolean, boolean];
  /** The run of joined roads it is in, and how far along that run it starts and ends. */
  run: number;
  runFromM: number;
  runToM: number;
  /** Its outline, measured from its start: convex. */
  outline: PadOutline;
}

export type DeckRibbons = ReadonlyMap<CityRoadEdge, DeckRibbon>;

export interface RibbonPoint {
  x: number;
  y: number;
  z: number;
}

/** A point on a side of the road (-1 left, 1 right, 0 its middle), `insetM` in from the edge. */
export function ribbonPoint(r: DeckRibbon, side: -1 | 0 | 1, t: number, insetM = 0): RibbonPoint {
  const { sections } = r;
  let k = 0;
  while (k + 2 < sections.length && t > sections[k + 1].t) k++;
  const [p, q] = [sections[k], sections[k + 1]];
  const f = (t - p.t) / (q.t - p.t);
  const [across0, across1] = [side * (p.half - insetM), side * (q.half - insetM)];
  const [along0, along1] = [p.along + across0 * p.slant, q.along + across1 * q.slant];
  const along = along0 + (along1 - along0) * f;
  const across = across0 + (across1 - across0) * f;
  return { x: r.x + r.ux * along + r.rx * across, y: p.y + (q.y - p.y) * f, z: r.z + r.uz * along + r.rz * across };
}

/** Where a side of the road passes `alongM` measured along its middle: the `t` for `ribbonPoint`. */
export function ribbonShareAt(r: DeckRibbon, side: -1 | 1, alongM: number): number {
  const on = ({ along, half, slant }: RibbonSection) => along + side * half * slant;
  const { sections } = r;
  let k = 0;
  while (k + 2 < sections.length && alongM > on(sections[k + 1])) k++;
  const [p, q] = [sections[k], sections[k + 1]];
  return p.t + (q.t - p.t) * Math.max(0, Math.min(1, (alongM - on(p)) / (on(q) - on(p))));
}

export function insideRibbon(r: DeckRibbon | undefined, x: number, z: number): boolean {
  return r !== undefined && insideOutline(r.outline, x - r.x, z - r.z);
}

/** Half the width of a raised road at its end at node `id`. */
export function ribbonEndHalf(r: DeckRibbon, id: number): number {
  return r.sections[r.edge.a === id ? 0 : r.sections.length - 1].half;
}

/** Whether nothing is needed between the roads at node `id`: they run on into each other. */
export function ribbonJoinedAt(r: DeckRibbon, id: number): boolean {
  return r.joined[r.edge.a === id ? 0 : 1];
}

interface Way {
  e: CityRoadEdge;
  length: number;
  /** Unit vector away from the node. */
  ux: number;
  uz: number;
}

/** The raised roads at each node, and the nodes where one of them just runs on into another. */
function joinsOf(nodes: readonly CityRoadNode[], decks: readonly CityRoadEdge[]): { ways: Map<number, Way[]>; joined: Set<number> } {
  const ways = new Map<number, Way[]>();
  for (const e of decks) {
    for (const [id, other] of [[e.a, e.b], [e.b, e.a]]) {
      const [n, o] = [nodes[id], nodes[other]];
      const length = Math.hypot(o.x - n.x, o.z - n.z);
      const list = ways.get(id) ?? [];
      list.push({ e, length, ux: (o.x - n.x) / (length || 1), uz: (o.z - n.z) / (length || 1) });
      ways.set(id, list);
    }
  }
  const joined = new Set<number>();
  for (const [id, list] of ways) {
    if (list.length !== 2 || nodes[id].neighbors.length !== 2) continue;
    const [p, q] = list;
    const dot = p.ux * q.ux + p.uz * q.uz;
    const shortest = Math.min(p.length, q.length);
    if (shortest < 0.5 || dot > MITRE_FROM_COS) continue;
    // Dead straight on, rounding can put `dot` a hair under -1.
    if (Math.min(p.e.halfWidth, q.e.halfWidth) * Math.sqrt(Math.max(0, 1 + dot) / (1 - dot)) <= shortest * MITRE_SHARE) joined.add(id);
  }
  return { ways, joined };
}

/**
 * Takes in the raised roads that are too short to narrow gently to the next
 * one, so that a lane is never promised more room than the rails leave it.
 * A road narrows over half its length at most.
 */
export function easeDeckWidths(nodes: readonly CityRoadNode[], decks: readonly CityRoadEdge[]): void {
  const { ways, joined } = joinsOf(nodes, decks);
  const open = [...joined];
  for (let id = open.pop(); id !== undefined; id = open.pop()) {
    const [p, q] = ways.get(id)!;
    for (const [way, next] of [[p, q], [q, p]]) {
      const most = next.e.halfWidth + way.length / (2 * NARROWING);
      if (way.e.halfWidth <= most + 1e-6) continue;
      way.e.halfWidth = most;
      const other = way.e.a === id ? way.e.b : way.e.a;
      if (joined.has(other)) open.push(other);
    }
  }
}

/** The shape of every raised road. */
export function bakeDeckRibbons(nodes: readonly CityRoadNode[], decks: readonly CityRoadEdge[]): Map<CityRoadEdge, DeckRibbon> {
  const { ways, joined } = joinsOf(nodes, decks);
  /** Where one road runs on into another: half the width there. */
  const halfAt = new Map([...joined].map((id) => [id, Math.min(...ways.get(id)!.map((w) => w.e.halfWidth))]));
  const runs = runsOf(decks, ways, halfAt);
  const ribbons = new Map<CityRoadEdge, DeckRibbon>();
  for (const e of decks) {
    const [a, b] = [nodes[e.a], nodes[e.b]];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length < 0.5) continue;
    const [ux, uz] = [(b.x - a.x) / length, (b.z - a.z) / length];
    const [rx, rz] = [uz, -ux];
    /** The slant of the line halfway between this road and the next at a node. */
    const slant = (id: number): number => {
      const next = halfAt.has(id) && ways.get(id)!.find((w) => w.e !== e);
      if (!next) return 0;
      const across = next.ux * rx + next.uz * rz;
      const away = e.a === id ? 1 : -1;
      return Math.abs(across) < 1e-6 ? 0 : (away * (1 + away * (next.ux * ux + next.uz * uz))) / across;
    };
    const [from, to] = [halfAt.get(e.a) ?? Infinity, halfAt.get(e.b) ?? Infinity];
    const half = (along: number) => Math.min(e.halfWidth, from + along / NARROWING, to + (length - along) / NARROWING);
    const [slant0, slant1] = [slant(e.a), slant(e.b)];
    const [wide0, wide1] = [(e.halfWidth - from) * NARROWING, length - (e.halfWidth - to) * NARROWING];
    const cuts = wide0 < wide1 ? [wide0, wide1] : [(length + (to - from) * NARROWING) / 2];
    const least = Math.max(0, Math.abs(slant0) * half(0)) + SECTION_GAP_M;
    const most = length - Math.abs(slant1) * half(length) - SECTION_GAP_M;
    const y = (along: number) => nodeY(a) + ((nodeY(b) - nodeY(a)) * along) / length;
    const sections: RibbonSection[] = [
      { t: 0, along: 0, half: half(0), slant: slant0, y: nodeY(a) },
      ...cuts.filter((along) => along > least && along < most).map((along) => ({ t: along / length, along, half: half(along), slant: 0, y: y(along) })),
      { t: 1, along: length, half: half(length), slant: slant1, y: nodeY(b) },
    ];
    const run = runs.get(e)!;
    const shape = { edge: e, length, x: a.x, z: a.z, ux, uz, rx, rz, sections, joined: [halfAt.has(e.a), halfAt.has(e.b)] as const, ...run };
    ribbons.set(e, { ...shape, outline: outlineOf(shape, sections) });
  }
  return ribbons;
}

function outlineOf(shape: Omit<DeckRibbon, 'outline'>, sections: readonly RibbonSection[]): PadOutline {
  const side = (s: -1 | 1) => sections.map(({ along, half, slant }) => {
    const across = s * half;
    const on = along + across * slant;
    return { x: shape.ux * on + shape.rx * across, z: shape.uz * on + shape.rz * across };
  });
  return [...side(1), ...side(-1).reverse()];
}

/** The runs of joined roads, and where along its run each road lies. */
function runsOf(decks: readonly CityRoadEdge[], ways: ReadonlyMap<number, readonly Way[]>, joined: ReadonlyMap<number, number>): Map<CityRoadEdge, Pick<DeckRibbon, 'run' | 'runFromM' | 'runToM'>> {
  const runs = new Map<CityRoadEdge, Pick<DeckRibbon, 'run' | 'runFromM' | 'runToM'>>();
  let run = 0;
  for (const first of decks) {
    if (runs.has(first)) continue;
    const open: Array<{ e: CityRoadEdge; id: number; atM: number; on: 1 | -1 }> = [{ e: first, id: first.a, atM: 0, on: 1 }];
    for (let next = open.pop(); next; next = open.pop()) {
      const { e, id, atM, on } = next;
      if (runs.has(e)) continue;
      const endM = atM + on * (ways.get(id)!.find((w) => w.e === e)!.length);
      runs.set(e, { run, runFromM: e.a === id ? atM : endM, runToM: e.a === id ? endM : atM });
      const other = e.a === id ? e.b : e.a;
      for (const [node, m, way] of [[other, endM, on], [id, atM, -on as 1 | -1]] as const) {
        if (!joined.has(node)) continue;
        for (const w of ways.get(node)!) if (!runs.has(w.e)) open.push({ e: w.e, id: node, atM: m, on: way });
      }
    }
    run++;
  }
  return runs;
}
