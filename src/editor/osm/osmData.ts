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
  if (head.startsWith('<')) return parseOsmXml(text);
  throw new Error('not OpenStreetMap data: expected OSM XML or Overpass JSON');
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
  for (const e of els) if (e.type === 'node' && e.lat !== undefined && e.lon !== undefined) nodes.set(e.id, [e.lat, e.lon]);
  const wayCoords = new Map<number, LatLon[]>();
  const ways: OsmWay[] = [];
  for (const e of els) {
    if (e.type !== 'way') continue;
    const coords = e.geometry
      ? e.geometry.flatMap((g): LatLon[] => (g ? [[g.lat, g.lon]] : []))
      : (e.nodes ?? []).flatMap((id): LatLon[] => {
          const n = nodes.get(id);
          return n ? [n] : [];
        });
    wayCoords.set(e.id, coords);
    ways.push({ id: e.id, tags: e.tags ?? {}, coords });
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
  let bounds: OsmData['bounds'] = null;
  const b = /<bounds\b[^>]*>/.exec(xml);
  if (b) {
    const a = attrs(b[0]);
    bounds = { minLat: Number(a.minlat), minLon: Number(a.minlon), maxLat: Number(a.maxlat), maxLon: Number(a.maxlon) };
  }
  for (const m of xml.matchAll(/<node\b([^>]*?)(\/>|>)/g)) {
    const a = attrs(m[1]);
    if (a.id && a.lat && a.lon) nodes.set(Number(a.id), [Number(a.lat), Number(a.lon)]);
  }
  const tagsOf = (body: string): Record<string, string> => {
    const t: Record<string, string> = {};
    for (const m of body.matchAll(/<tag\b([^>]*)\/?>/g)) {
      const a = attrs(m[1]);
      if (a.k !== undefined) t[a.k] = a.v ?? '';
    }
    return t;
  };
  const ways: OsmWay[] = [];
  const wayCoords = new Map<number, LatLon[]>();
  for (const m of xml.matchAll(/<way\b([^>]*)>([\s\S]*?)<\/way>/g)) {
    const id = Number(attrs(m[1]).id);
    const coords = [...m[2].matchAll(/<nd\b([^>]*)\/?>/g)].flatMap((nd): LatLon[] => {
      const a = attrs(nd[1]);
      if (a.lat && a.lon) return [[Number(a.lat), Number(a.lon)]];
      const n = nodes.get(Number(a.ref));
      return n ? [n] : [];
    });
    wayCoords.set(id, coords);
    ways.push({ id, tags: tagsOf(m[2]), coords });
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
