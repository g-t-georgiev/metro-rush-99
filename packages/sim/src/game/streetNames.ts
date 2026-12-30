import type { CityRoadGraph, CityRoadNode } from './cityBake';
import { type CityRoadEdge, distanceToEdge, edgeHeightAt, edgesNear } from './roadNetwork';

/** A road further than this above or below a place is not the one it is on, m. */
const SAME_ROAD_M = 1.6;
/** This near a crossing, m, a place is at it. */
const AT_CROSSING_M = 18;
/** No crossing further than this, m, says where a place is. */
const FAR_M = 700;

const KINDS = 'Street|St|Avenue|Ave|Boulevard|Blvd|Drive|Dr|Road|Rd|Place|Pl|Court|Ct|Lane|Ln|Way|Parkway|Pkwy|Terrace|Highway';
const KIND = new RegExp(`\\s+(${KINDS})$`, 'i');
/** The side of town in front of a name; in "West Street" it is the name. */
const COMPASS = new RegExp(`^(North|South|East|West|N|S|E|W)\\s+(?!(${KINDS})$)`, 'i');

/** A street's name as people say it: "South Spring Street" is "Spring Street", but "West Street" stays. */
export function saidStreet(name: string): string {
  return name.replace(COMPASS, '');
}

/** The shortest that still says which street it is, for small screens: "Spring", "5th", "Lower Wacker". Takes a name as said, since the "South" of "South Water Street" is no side of town. */
export function briefStreet(said: string): string {
  const brief = said.replace(KIND, '');
  // "North Avenue" and "Park Avenue" would be a direction and a park.
  return /^(North|South|East|West|Park|Lake|Upper|Lower|Main|State|Grand|Canal|Bridge|River|Union|Water)$/i.test(brief) ? said : brief;
}

/** A street's said name in a sentence: a freeway has its article, "the Harbor Freeway". */
export function streetWords(said: string, brief = false): string {
  return /(Freeway|Expressway)$/i.test(said) ? `the ${said}` : brief ? briefStreet(said) : said;
}

/** Where a place is: on a street near where another crosses it, right at a crossing, or, off the named streets, near one. Names are as said. */
export type StreetPlace =
  | { kind: 'on'; street: string; near: string | null }
  | { kind: 'at' | 'near'; streets: readonly [string, string] };

interface Way {
  to: number;
  lengthM: number;
  name: string | undefined;
}

/** Says where places in a city are, by its streets' names. Made once per city. */
export class StreetNames {
  private readonly ways = new Map<number, Way[]>();

  constructor(private readonly graph: Readonly<Pick<CityRoadGraph, 'nodes' | 'edges'>>) {
    const { nodes, edges = [] } = graph;
    for (const e of edges) {
      const name = e.name && saidStreet(e.name);
      const lengthM = Math.hypot(nodes[e.a].x - nodes[e.b].x, nodes[e.a].z - nodes[e.b].z);
      this.add(e.a, { to: e.b, lengthM, name });
      this.add(e.b, { to: e.a, lengthM, name });
    }
  }

  /** Where (x, z) is, for something whose wheels are at height `y`, naming no crossing further than `farM`; null if there is nothing to name. */
  public placeAt(x: number, y: number, z: number, farM = FAR_M): StreetPlace | null {
    const { nodes, edges = [] } = this.graph;
    let on: CityRoadEdge | null = null;
    let bestM = Infinity;
    for (const e of edgesNear(nodes, edges, x, z)) {
      const d = distanceToEdge(nodes, e, x, z);
      // In a junction, the named one of two roads.
      const cost = d + (e.name ? 0 : e.halfWidth);
      if (d > e.halfWidth || cost >= bestM || Math.abs(edgeHeightAt(nodes, e, x, z) - y) > SAME_ROAD_M) continue;
      [on, bestM] = [e, cost];
    }
    if (on?.name) {
      const street = saidStreet(on.name);
      const from: [number, number][] = [on.a, on.b].map((id) => [id, Math.hypot(nodes[id].x - x, nodes[id].z - z)]);
      const found = this.search(from, (w) => w.name === street, (id) => this.crossOf(id, street), farM);
      if (found && found.distM < AT_CROSSING_M) return { kind: 'at', streets: [street, found.what] };
      return { kind: 'on', street, near: found?.what ?? null };
    }
    const start = on ? [on.a, on.b] : [this.nearestNode(x, y, z)].filter((id) => id >= 0);
    const found = this.search(start.map((id) => [id, Math.hypot(nodes[id].x - x, nodes[id].z - z)]), () => true, (id) => this.crossing(id), farM);
    return found && { kind: 'near', streets: found.what };
  }

  private add(id: number, way: Way): void {
    const ways = this.ways.get(id);
    if (ways) ways.push(way);
    else this.ways.set(id, [way]);
  }

  /** Another street at that junction; Hope Place where it leaves Hope Street tells nobody anything. */
  private crossOf(id: number, street: string): string | null {
    return this.ways.get(id)?.find((w) => w.name && briefStreet(w.name) !== briefStreet(street))?.name ?? null;
  }

  private crossing(id: number): readonly [string, string] | null {
    const first = this.ways.get(id)?.find((w) => w.name)?.name;
    const second = first && this.crossOf(id, first);
    return first && second ? [first, second] : null;
  }

  /** The first junction by road, nearest first, that `look` finds something at. */
  private search<T>(from: readonly (readonly [number, number])[], along: (way: Readonly<Way>) => boolean, look: (id: number) => T | null, farM: number): { what: T; distM: number } | null {
    const dist = new Map<number, number>(from);
    const done = new Set<number>();
    for (;;) {
      let id = -1;
      let distM = farM;
      for (const [n, d] of dist) if (!done.has(n) && d < distM) [id, distM] = [n, d];
      if (id < 0) return null;
      const what = look(id);
      if (what !== null) return { what, distM };
      done.add(id);
      for (const w of this.ways.get(id) ?? []) if (along(w) && distM + w.lengthM < (dist.get(w.to) ?? Infinity)) dist.set(w.to, distM + w.lengthM);
    }
  }

  private nearestNode(x: number, y: number, z: number): number {
    let best: Readonly<CityRoadNode> | null = null;
    let bestM = FAR_M;
    for (const n of this.graph.nodes) {
      const d = Math.hypot(n.x - x, n.z - z) + Math.abs((n.y ?? 0) - y) * 4;
      if (d < bestM) [best, bestM] = [n, d];
    }
    return best?.id ?? -1;
  }
}

/** That place in words that follow a verb: "on Spring Street near 5th Street"; brief: "on Spring near 5th". */
export function placeWords(place: Readonly<StreetPlace>, brief = false): string {
  const say = (street: string): string => streetWords(street, brief);
  if (place.kind === 'on') return `on ${say(place.street)}${place.near ? ` near ${say(place.near)}` : ''}`;
  return `${place.kind} ${place.streets.map(say).join(' and ')}`;
}
