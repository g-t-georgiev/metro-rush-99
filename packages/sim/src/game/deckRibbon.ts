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
/** The pieces of a rounded bend are shorter than this. */
const BEND_PIECE_M = 20;
/** A sharper turn than this (cosine of the angle between the two roads) is a corner with a slab of its own. */
const MITRE_FROM_COS = -Math.cos((75 * Math.PI) / 180);
/** The slanted end takes up at most this share of a road. */
const MITRE_SHARE = 0.45;
const SECTION_GAP_M = 0.1;

export interface RibbonSection {
  /** Share of the way from the road's start to its end. */
  t: number;
  along: number;
  /** How far it reaches to the left and to the right of its middle line there. */
  halves: readonly [left: number, right: number];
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

/** How far a road reaches to a side there: 0 for its middle. */
export function halfOn({ halves }: RibbonSection, side: -1 | 0 | 1): number {
  return side < 0 ? halves[0] : side > 0 ? halves[1] : 0;
}

/** A point on a side of the road (-1 left, 1 right, 0 its middle), `insetM` in from the edge. */
export function ribbonPoint(r: DeckRibbon, side: -1 | 0 | 1, t: number, insetM = 0): RibbonPoint {
  const { sections } = r;
  let k = 0;
  while (k + 2 < sections.length && t > sections[k + 1].t) k++;
  const [p, q] = [sections[k], sections[k + 1]];
  const f = (t - p.t) / (q.t - p.t);
  const [across0, across1] = [side * (halfOn(p, side) - insetM), side * (halfOn(q, side) - insetM)];
  const [along0, along1] = [p.along + across0 * p.slant, q.along + across1 * q.slant];
  const along = along0 + (along1 - along0) * f;
  const across = across0 + (across1 - across0) * f;
  return { x: r.x + r.ux * along + r.rx * across, y: p.y + (q.y - p.y) * f, z: r.z + r.uz * along + r.rz * across };
}

/** Where a side of the road passes `alongM` measured along its middle: the `t` for `ribbonPoint`. */
export function ribbonShareAt(r: DeckRibbon, side: -1 | 1, alongM: number): number {
  const on = (s: RibbonSection) => s.along + side * halfOn(s, side) * s.slant;
  const { sections } = r;
  let k = 0;
  while (k + 2 < sections.length && alongM > on(sections[k + 1])) k++;
  const [p, q] = [sections[k], sections[k + 1]];
  return p.t + (q.t - p.t) * Math.max(0, Math.min(1, (alongM - on(p)) / (on(q) - on(p))));
}

export function insideRibbon(r: DeckRibbon | undefined, x: number, z: number): boolean {
  return r !== undefined && insideOutline(r.outline, x - r.x, z - r.z);
}

/** How far a raised road reaches out at its end at node `id`: to its right (1) or left (-1), looking away from the node. */
export function ribbonEndHalf(r: DeckRibbon, id: number, side: 1 | -1): number {
  return r.edge.a === id ? halfOn(r.sections[0], side) : halfOn(r.sections[r.sections.length - 1], side === 1 ? -1 : 1);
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
  const lengths = new Map(decks.map((e) => [e, Math.hypot(nodes[e.b].x - nodes[e.a].x, nodes[e.b].z - nodes[e.a].z)]));
  // One road taken in can leave the next too wide for it.
  for (let changed = true; changed; ) {
    changed = false;
    for (const [e, ends] of endHalves(nodes, decks, ways, joined)) {
      const most = Math.min(...ends.flat()) + lengths.get(e)! / (2 * NARROWING);
      if (e.halfWidth <= most + 1e-6) continue;
      e.halfWidth = most;
      changed = true;
    }
  }
}

type Halves = [left: number, right: number];

/**
 * How far each side of a raised road may reach out at either end. Where two
 * run on into each other that is the narrower one's edge; at a junction it is
 * the edge of the road that goes on from it on that side. A wide road comes in
 * towards that over as many pieces as it takes, one side by itself if need be.
 */
function endHalves(nodes: readonly CityRoadNode[], decks: readonly CityRoadEdge[], ways: ReadonlyMap<number, readonly Way[]>, joined: ReadonlySet<number>): Map<CityRoadEdge, [Halves, Halves]> {
  const ends = new Map<CityRoadEdge, [Halves, Halves]>(decks.map((e) => [e, [[e.halfWidth, e.halfWidth], [e.halfWidth, e.halfWidth]]]));
  /** The side of a road's end that lies towards increasing angle (1) or the other way (-1), seen from node `id`. */
  const slot = (e: CityRoadEdge, id: number, side: 1 | -1): [Halves, 0 | 1] => {
    const end = e.a === id ? 0 : 1;
    return [ends.get(e)![end], (side === 1) === (end === 0) ? 1 : 0];
  };
  for (const [id, list] of ways) {
    if (joined.has(id) || list.length < 2) continue;
    for (const { road, next } of throughSides(list)) {
      const turn = Math.cos(road.angle - next.angle + Math.PI);
      const [wide, narrow, side] = road.w.e.halfWidth > next.w.e.halfWidth ? ([road, next, 1] as const) : ([next, road, -1] as const);
      const [half, k] = slot(wide.w.e, id, side);
      const edge = Math.max(turnRoomBeside(list, wide, side), narrow.w.e.halfWidth / Math.max(0.5, turn));
      if (wide.w.e.halfWidth - edge > LITTLE_WIDER_M) half[k] = Math.min(half[k], edge);
    }
  }
  const lengthOf = (e: CityRoadEdge) => Math.hypot(nodes[e.b].x - nodes[e.a].x, nodes[e.b].z - nodes[e.a].z);
  for (let open: Iterable<CityRoadEdge> = decks, more = true; more; ) {
    const touched = new Set<CityRoadEdge>();
    for (const e of open) {
      const [a, b] = ends.get(e)!;
      const most = lengthOf(e) / NARROWING;
      for (const k of [0, 1] as const) {
        a[k] = Math.min(a[k], b[k] + most);
        b[k] = Math.min(b[k], a[k] + most);
      }
      for (const id of [e.a, e.b]) {
        if (!joined.has(id)) continue;
        const other = ways.get(id)!.find((w) => w.e !== e)!.e;
        for (const side of [1, -1] as const) {
          const [mine, k] = slot(e, id, side);
          const [its, q] = slot(other, id, side === 1 ? -1 : 1);
          if (its[q] > mine[k] + 1e-9) touched.add(other);
          else if (mine[k] > its[q] + 1e-9) touched.add(e);
          mine[k] = its[q] = Math.min(mine[k], its[q]);
        }
      }
    }
    open = touched;
    more = touched.size > 0;
  }
  return ends;
}

/** A road this little wider than the next is not narrowed for it: the short rail between their edges stands in no lane. */
const LITTLE_WIDER_M = 1;
/** Of roads that leave a junction within this angle of each other, the one that reaches furthest out sets its edge. */
const FANS_OUT_WITHIN = 0.8;
/** Turning sharper than this from one road into another is a U-turn, not a lane. */
export const U_TURN_FROM = 2.2;
/** This far in from the edge of the narrower of two roads, cars turn from one into the other. */
const TURN_LANE_EDGE_M = 1.4;

/** How far out on a side of a road cars swing that turn into it, or out of it, to the other side. */
function turnRoomBeside(list: readonly Way[], road: AngledWay, side: 1 | -1): number {
  return list.reduce((room, w) => {
    const turn = Math.atan2(w.ux, w.uz) - road.angle;
    if (w === road.w || Math.cos(turn) >= Math.cos(Math.PI - U_TURN_FROM) || Math.sin(turn) * side > 0) return room;
    return Math.max(room, Math.min(w.e.halfWidth, road.w.e.halfWidth) - TURN_LANE_EDGE_M);
  }, 0);
}

/** A road comes in for one that goes on from it at less than this angle to it. */
const NARROWS_WITHIN = 0.9;

interface AngledWay {
  w: Way;
  /** Its direction away from the node, as `atan2(x, z)`. */
  angle: number;
}

/** Roads that leave a node within this angle of each other run side by side at first. */
export const SIDE_BY_SIDE = 0.45;
/** From this angle between them (times pi) two roads go on into each other rather than fork, up to where their outside is a rounded bend. */
export const GOES_ON_FROM = Math.PI * 0.95;
/** A bend this sharp or sharper, measured round its outside, is rounded, as is a dead end (cars turn there); a gentler one gets a straight rail. */
export const ROUND_BEND_FROM = Math.PI * 1.12;

/** The pairs of roads that go on into each other along one side of a junction: `next` comes after `road` by angle. Of roads side by side, the one furthest out. */
function throughSides(list: readonly Way[]): Array<{ road: AngledWay; next: AngledWay }> {
  const roads = list.map((w) => ({ w, angle: Math.atan2(w.ux, w.uz) })).sort((a, b) => a.angle - b.angle);
  const outermost = (road: AngledWay) =>
    roads.reduce((best, r) => {
      const turn = Math.atan2(Math.sin(r.angle - road.angle), Math.cos(r.angle - road.angle));
      const out = (q: AngledWay) => q.w.e.halfWidth * Math.cos(q.angle - road.angle);
      return Math.abs(turn) < FANS_OUT_WITHIN && out(r) > out(best) + 0.01 ? r : best;
    }, road);
  return roads.flatMap((first, i) => {
    const second = roads[(i + 1) % roads.length];
    const sweep = second.angle - first.angle + (i + 1 < roads.length ? 0 : Math.PI * 2);
    return Math.abs(sweep - Math.PI) < NARROWS_WITHIN ? [{ road: outermost(first), next: outermost(second) }] : [];
  });
}

export function bakeDeckRibbons(nodes: readonly CityRoadNode[], decks: readonly CityRoadEdge[]): Map<CityRoadEdge, DeckRibbon> {
  const { ways, joined } = joinsOf(nodes, decks);
  const ends = endHalves(nodes, decks, ways, joined);
  const runs = runsOf(decks, ways, joined);
  const ribbons = new Map<CityRoadEdge, DeckRibbon>();
  for (const e of decks) {
    const [a, b] = [nodes[e.a], nodes[e.b]];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length < 0.5) continue;
    const [ux, uz] = [(b.x - a.x) / length, (b.z - a.z) / length];
    const [rx, rz] = [uz, -ux];
    /** The slant of the line halfway between this road and the next at a node. */
    const slant = (id: number): number => {
      const next = joined.has(id) && ways.get(id)!.find((w) => w.e !== e);
      if (!next) return 0;
      const across = next.ux * rx + next.uz * rz;
      const away = e.a === id ? 1 : -1;
      return Math.abs(across) < 1e-6 ? 0 : (away * (1 + away * (next.ux * ux + next.uz * uz))) / across;
    };
    const [start, end] = ends.get(e)!;
    // A side that comes in at one end only does so twice as gently in a short piece: those of a bend then make one straight taper, not a staircase.
    const gentle = (k: 0 | 1): number => {
      const narrower = Math.max(e.halfWidth - start[k], e.halfWidth - end[k]);
      const oneEnd = Math.min(e.halfWidth - start[k], e.halfWidth - end[k]) < 1e-6;
      return oneEnd && narrower > 1e-6 && length < BEND_PIECE_M ? Math.max(NARROWING, Math.min(NARROWING * 2, length / narrower)) : NARROWING;
    };
    const halvesAt = (along: number): Halves => {
      const half = (k: 0 | 1) => Math.min(e.halfWidth, start[k] + along / gentle(k), end[k] + (length - along) / gentle(k));
      return [half(0), half(1)];
    };
    const [slant0, slant1] = [slant(e.a), slant(e.b)];
    // Where a side stops widening and where it starts to narrow.
    const cuts = ([0, 1] as const).flatMap((k) => {
      const [wide0, wide1] = [(e.halfWidth - start[k]) * gentle(k), length - (e.halfWidth - end[k]) * gentle(k)];
      return wide0 < wide1 ? [wide0, wide1] : [(length + (end[k] - start[k]) * gentle(k)) / 2];
    });
    const least = Math.max(0, Math.abs(slant0) * Math.max(...halvesAt(0))) + SECTION_GAP_M;
    const most = length - Math.abs(slant1) * Math.max(...halvesAt(length)) - SECTION_GAP_M;
    const y = (along: number) => nodeY(a) + ((nodeY(b) - nodeY(a)) * along) / length;
    const inner = cuts.filter((along) => along > least && along < most).sort((p, q) => p - q);
    const sections: RibbonSection[] = [
      { t: 0, along: 0, halves: halvesAt(0), slant: slant0, y: nodeY(a) },
      ...inner.filter((along, i) => i === 0 || along - inner[i - 1] > SECTION_GAP_M).map((along) => ({ t: along / length, along, halves: halvesAt(along), slant: 0, y: y(along) })),
      { t: 1, along: length, halves: halvesAt(length), slant: slant1, y: nodeY(b) },
    ];
    const run = runs.get(e)!;
    const shape = { edge: e, length, x: a.x, z: a.z, ux, uz, rx, rz, sections, joined: [joined.has(e.a), joined.has(e.b)] as const, ...run };
    ribbons.set(e, { ...shape, outline: outlineOf(shape, sections) });
  }
  return ribbons;
}

function outlineOf(shape: Omit<DeckRibbon, 'outline'>, sections: readonly RibbonSection[]): PadOutline {
  const side = (s: -1 | 1) => sections.map((section) => {
    const across = s * halfOn(section, s);
    const on = section.along + across * section.slant;
    return { x: shape.ux * on + shape.rx * across, z: shape.uz * on + shape.rz * across };
  });
  return [...side(1), ...side(-1).reverse()];
}

/** The runs of joined roads, and where along its run each road lies. */
function runsOf(decks: readonly CityRoadEdge[], ways: ReadonlyMap<number, readonly Way[]>, joined: ReadonlySet<number>): Map<CityRoadEdge, Pick<DeckRibbon, 'run' | 'runFromM' | 'runToM'>> {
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
