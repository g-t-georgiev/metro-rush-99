import { mkdirSync, writeFileSync } from 'node:fs';
import { parseOsmXml, OsmData } from '../src/editor/osm/osmData';

const CITIES = [
  {
    id: 'los-angeles',
    lat: 34.0466,
    lon: -118.2551,
    halfM: 1100,
    grid: 4,
    out: 'data/osm/los-angeles-full.json',
  },
  {
    id: 'chicago',
    lat: 41.883,
    lon: -87.63,
    halfM: 1100,
    grid: 4,
    out: 'data/osm/chicago-full.json',
  },
];

async function fetchTile(s: number, w: number, n: number, e: number): Promise<OsmData> {
  const url = `https://api.openstreetmap.org/api/0.6/map?bbox=${w.toFixed(6)},${s.toFixed(6)},${e.toFixed(6)},${n.toFixed(6)}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'MetroRush99LevelBuilder/1.0' },
    });
    if (res.ok) {
      const xml = await res.text();
      return parseOsmXml(xml);
    }
    if (res.status === 400 || res.status === 509 || res.status === 429) {
      await new Promise((r) => setTimeout(r, attempt * 1500));
      continue;
    }
    throw new Error(`OSM API ${res.status} for ${url}`);
  }
  throw new Error(`OSM API retries exhausted for ${url}`);
}

async function fetchCity(city: (typeof CITIES)[number]) {
  const padM = city.halfM + 150;
  const dLat = padM / 110_574;
  const dLon = padM / (111_320 * Math.cos((city.lat * Math.PI) / 180));
  const minLat = city.lat - dLat;
  const maxLat = city.lat + dLat;
  const minLon = city.lon - dLon;
  const maxLon = city.lon + dLon;

  const ways = new Map<number, OsmData['ways'][number]>();
  const relations = new Map<number, OsmData['relations'][number]>();

  const stepLat = (maxLat - minLat) / city.grid;
  const stepLon = (maxLon - minLon) / city.grid;
  let tileIdx = 0;
  const total = city.grid * city.grid;

  for (let iy = 0; iy < city.grid; iy++) {
    for (let ix = 0; ix < city.grid; ix++) {
      tileIdx++;
      const s = minLat + iy * stepLat;
      const n = minLat + (iy + 1) * stepLat;
      const w = minLon + ix * stepLon;
      const e = minLon + (ix + 1) * stepLon;
      console.log(`[${city.id}] tile ${tileIdx}/${total}...`);
      const part = await fetchTile(s, w, n, e);
      for (const way of part.ways) {
        if (way.coords.length >= 2 && !ways.has(way.id)) ways.set(way.id, way);
      }
      for (const rel of part.relations) {
        if (rel.ways.length > 0 && !relations.has(rel.id)) relations.set(rel.id, rel);
      }
    }
  }

  // Emit standard Overpass JSON with `geometry` so parseOsm loads it instantaneously.
  const elements = [
    ...[...ways.values()].map((w) => ({
      type: 'way' as const,
      id: w.id,
      tags: w.tags,
      geometry: w.coords.map(([lat, lon]) => ({ lat, lon })),
    })),
    ...[...relations.values()].map((r) => ({
      type: 'relation' as const,
      id: r.id,
      tags: r.tags,
      members: r.ways.map((m) => ({
        type: 'way',
        ref: 0,
        role: m.role,
        geometry: m.coords.map(([lat, lon]) => ({ lat, lon })),
      })),
    })),
  ];

  const payload = {
    version: 0.6,
    generator: 'MetroRush99 OSM Tile Merger (data © OpenStreetMap contributors, ODbL)',
    bounds: { minlat: minLat, minlon: minLon, maxlat: maxLat, maxlon: maxLon },
    elements,
  };

  mkdirSync('data/osm', { recursive: true });
  const text = JSON.stringify(payload);
  writeFileSync(city.out, text);
  console.log(`Saved ${city.out}: ${ways.size} ways, ${relations.size} relations (${Math.round(text.length / 1024)} KB)`);
}

for (const city of CITIES) {
  await fetchCity(city);
}
