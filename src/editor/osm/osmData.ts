/*
 * OpenStreetMap data as the importer reads it: ways (with their points
 * resolved to latitude and longitude) and multipolygon relations, from
 * either an OSM XML export (`.osm`, "Export" on openstreetmap.org) or an
 * Overpass API JSON answer (`out geom;` or `out body; >; out skel qt;`).
 */

export type Tags = Readonly<Record<string, string>>;
export type LatLon = readonly [number, number];

export interface OsmWay {
  id: number;
  tags: Tags;
  /** Its points, in order; a closed way repeats its first point last. */
  coords: LatLon[];
  /** OSM node IDs corresponding to `coords`, when present in the source data. */
  nodeIds?: number[];
  /** Elevation (m) per point from OSM node `ele` tags, when present. */
  nodeEles?: Array<number | undefined>;
}

export interface OsmRelation {
  id: number;
  tags: Tags;
  /** Member ways with their role (`outer`, `inner`, ...), resolved to points. */
  ways: Array<{ role: string; coords: LatLon[] }>;
}

export interface OsmData {
  bounds: { minLat: number; minLon: number; maxLat: number; maxLon: number } | null;
  ways: OsmWay[];
  relations: OsmRelation[];
}

/** Reads OSM XML or Overpass JSON, whichever `text` is. */
export function parseOsm(text: string): OsmData {
  const head = text.trimStart();
  if (head.startsWith('{')) return parseOverpassJson(JSON.parse(text) as OverpassJson);
  // A broken server answers with a web page: that is an error, not an empty area.
  if (head.startsWith('<') && /<osm[\s>]/.test(head.slice(0, 2000))) return parseOsmXml(text);
  throw new Error('not OpenStreetMap data: expected OSM XML or Overpass JSON');
}

function parseEle(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const m = /^\s*([+-]?\d+(?:\.\d+)?)/.exec(raw);
  if (!m) return undefined;
  const v = Number.parseFloat(m[1]);
  return Number.isFinite(v) ? v : undefined;
}

interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  nodes?: number[];
  geometry?: Array<{ lat: number; lon: number } | null>;
  members?: Array<{ type: string; ref: number; role: string; geometry?: Array<{ lat: number; lon: number } | null> }>;
  tags?: Record<string, string>;
}
interface OverpassJson {
  elements?: OverpassElement[];
  bounds?: { minlat: number; minlon: number; maxlat: number; maxlon: number };
}

export function parseOverpassJson(json: OverpassJson): OsmData {
  const els = json.elements ?? [];
  const nodes = new Map<number, LatLon>();
  const nodeEleMap = new Map<number, number>();
  for (const e of els) {
    if (e.type === 'node' && e.lat !== undefined && e.lon !== undefined) {
      nodes.set(e.id, [e.lat, e.lon]);
      const ele = parseEle(e.tags?.ele);
      if (ele !== undefined) nodeEleMap.set(e.id, ele);
    }
  }
  const wayCoords = new Map<number, LatLon[]>();
  const ways: OsmWay[] = [];
  for (const e of els) {
    if (e.type !== 'way') continue;
    const coords: LatLon[] = [];
    const nodeIds: number[] = [];
    const nodeEles: Array<number | undefined> = [];
    let hasNodeIds = true;
    let hasEles = false;
    if (e.geometry) {
      const nids = e.nodes && e.nodes.length === e.geometry.length ? e.nodes : null;
      if (!nids) hasNodeIds = false;
      e.geometry.forEach((g, idx) => {
        if (!g) return;
        coords.push([g.lat, g.lon]);
        const nid = nids?.[idx];
        if (nid !== undefined) {
          nodeIds.push(nid);
          const ele = nodeEleMap.get(nid);
          if (ele !== undefined) hasEles = true;
          nodeEles.push(ele);
        } else {
          hasNodeIds = false;
          nodeEles.push(undefined);
        }
      });
    } else {
      for (const id of e.nodes ?? []) {
        const n = nodes.get(id);
        if (!n) continue;
        coords.push(n);
        nodeIds.push(id);
        const ele = nodeEleMap.get(id);
        if (ele !== undefined) hasEles = true;
        nodeEles.push(ele);
      }
      if (!e.nodes || coords.length !== e.nodes.length) hasNodeIds = false;
    }
    wayCoords.set(e.id, coords);
    const way: OsmWay = { id: e.id, tags: e.tags ?? {}, coords };
    if (hasNodeIds && nodeIds.length === coords.length && coords.length > 0) way.nodeIds = nodeIds;
    if (hasEles && nodeEles.length === coords.length) way.nodeEles = nodeEles;
    ways.push(way);
  }
  const relations: OsmRelation[] = [];
  for (const e of els) {
    if (e.type !== 'relation') continue;
    const members = (e.members ?? []).flatMap((m) => {
      if (m.type !== 'way') return [];
      const coords = m.geometry ? m.geometry.flatMap((g): LatLon[] => (g ? [[g.lat, g.lon]] : [])) : (wayCoords.get(m.ref) ?? []);
      return coords.length >= 2 ? [{ role: m.role, coords }] : [];
    });
    relations.push({ id: e.id, tags: e.tags ?? {}, ways: members });
  }
  const b = json.bounds;
  return { bounds: b ? { minLat: b.minlat, minLon: b.minlon, maxLat: b.maxlat, maxLon: b.maxlon } : null, ways, relations };
}

/** Why Overpass gave up part way ("runtime error: Query timed out ..."), or null: what it sent then has holes. */
export function overpassFailure(text: string): string | null {
  const m = /"remark"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
  return m && /error|timed out|out of memory/i.test(m[1]) ? m[1] : null;
}

/** Attribute values of one XML start tag. */
function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[m[1]] = unescapeXml(m[3] ?? m[4] ?? '');
  return out;
}

function unescapeXml(s: string): string {
  return s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) => {
    const named: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
    if (named[e.toLowerCase()]) return named[e.toLowerCase()];
    return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  });
}

export function parseOsmXml(xml: string): OsmData {
  const nodes = new Map<number, LatLon>();
  const nodeEleMap = new Map<number, number>();
  let bounds: OsmData['bounds'] = null;
  const b = /<bounds\b[^>]*>/.exec(xml);
  if (b) {
    const a = attrs(b[0]);
    bounds = { minLat: Number(a.minlat), minLon: Number(a.minlon), maxLat: Number(a.maxlat), maxLon: Number(a.maxlon) };
  }
  const tagsOf = (body: string): Record<string, string> => {
    const t: Record<string, string> = {};
    for (const m of body.matchAll(/<tag\b([^>]*)\/?>/g)) {
      const a = attrs(m[1]);
      if (a.k !== undefined) t[a.k] = a.v ?? '';
    }
    return t;
  };
  for (const m of xml.matchAll(/<node\b([^>]*?)(?:\/>|>([\s\S]*?)<\/node>)/g)) {
    const a = attrs(m[1]);
    if (a.id && a.lat && a.lon) {
      const id = Number(a.id);
      nodes.set(id, [Number(a.lat), Number(a.lon)]);
      const ele = parseEle(a.ele ?? (m[2] ? tagsOf(m[2]).ele : undefined));
      if (ele !== undefined) nodeEleMap.set(id, ele);
    }
  }
  const ways: OsmWay[] = [];
  const wayCoords = new Map<number, LatLon[]>();
  for (const m of xml.matchAll(/<way\b([^>]*)>([\s\S]*?)<\/way>/g)) {
    const id = Number(attrs(m[1]).id);
    const coords: LatLon[] = [];
    const nodeIds: number[] = [];
    const nodeEles: Array<number | undefined> = [];
    let hasNodeIds = true;
    let hasEles = false;
    for (const nd of m[2].matchAll(/<nd\b([^>]*)\/?>/g)) {
      const a = attrs(nd[1]);
      const ref = a.ref ? Number(a.ref) : NaN;
      const ele = a.ele !== undefined ? parseEle(a.ele) : Number.isFinite(ref) ? nodeEleMap.get(ref) : undefined;
      if (ele !== undefined) hasEles = true;
      if (a.lat && a.lon) {
        coords.push([Number(a.lat), Number(a.lon)]);
        if (Number.isFinite(ref)) nodeIds.push(ref);
        else hasNodeIds = false;
        nodeEles.push(ele);
      } else if (Number.isFinite(ref)) {
        const n = nodes.get(ref);
        if (n) {
          coords.push(n);
          nodeIds.push(ref);
          nodeEles.push(ele);
        }
      }
    }
    wayCoords.set(id, coords);
    const way: OsmWay = { id, tags: tagsOf(m[2]), coords };
    if (hasNodeIds && nodeIds.length === coords.length && coords.length > 0) way.nodeIds = nodeIds;
    if (hasEles && nodeEles.length === coords.length) way.nodeEles = nodeEles;
    ways.push(way);
  }
  const relations: OsmRelation[] = [];
  for (const m of xml.matchAll(/<relation\b([^>]*)>([\s\S]*?)<\/relation>/g)) {
    const members = [...m[2].matchAll(/<member\b([^>]*)\/?>/g)].flatMap((mm) => {
      const a = attrs(mm[1]);
      if (a.type !== 'way') return [];
      const coords = wayCoords.get(Number(a.ref)) ?? [];
      return coords.length >= 2 ? [{ role: a.role ?? '', coords }] : [];
    });
    relations.push({ id: Number(attrs(m[1]).id), tags: tagsOf(m[2]), ways: members });
  }
  return { bounds, ways, relations };
}

/**
 * The Overpass query for everything the importer uses inside a box
 * (south, west, north, east in degrees), answered with each way's points.
 */
export function overpassQuery(south: number, west: number, north: number, east: number): string {
  const bb = `(${south},${west},${north},${east})`;
  return [
    '[out:json][timeout:90];',
    '(',
    `way["highway"]${bb};`,
    `way["building"]${bb};`,
    `relation["building"]${bb};`,
    `way["natural"~"^(water|coastline)$"]${bb};`,
    `relation["natural"="water"]${bb};`,
    `way["waterway"]${bb};`,
    `relation["waterway"="riverbank"]${bb};`,
    `way["landuse"]${bb};`,
    `way["leisure"]${bb};`,
    `relation["leisure"="park"]${bb};`,
    `way["amenity"="parking"]${bb};`,
    `way["place"="square"]${bb};`,
    ');',
    'out geom;',
  ].join('');
}
