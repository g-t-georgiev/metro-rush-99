import { describe, expect, test } from 'bun:test';
import { surfaceAt } from '@metro/sim/game/cityBake';
import { openLevelData } from '../src/editor/levelSource';
import { clipPolygon, clipPolyline, fitBox, simplify } from '../src/editor/osm/geometry';
import { overpassQuery, parseOsm } from '../src/editor/osm/osmData';
import { OSM_ATTRIBUTION, osmToLevel, seaFromCoastline } from '../src/editor/osm/osmToLevel';

/*
 * OpenStreetMap import (real-city support, step 4): a small made-up piece of
 * map, written the way an OSM export writes it, turned into a level.
 */

const LAT0 = 34.05;
const LON0 = -118.25;
const M_PER_LON = 111_320 * Math.cos((LAT0 * Math.PI) / 180);
const M_PER_LAT = 110_574;
/** Metres east (x) and south (z) of the centre to latitude, longitude. */
const ll = (x: number, z: number): [number, number] => [LAT0 - z / M_PER_LAT, LON0 + x / M_PER_LON];

/** An OSM XML document built from ways given in metres. */
function osmXml(ways: Array<{ pts: Array<[number, number]>; tags: Record<string, string>; closed?: boolean }>): string {
  let nid = 1;
  const nodes: string[] = [];
  const body: string[] = [];
  ways.forEach((w, i) => {
    const ids = w.pts.map(([x, z]) => {
      const [lat, lon] = ll(x, z);
      nodes.push(`  <node id="${nid}" lat="${lat.toFixed(8)}" lon="${lon.toFixed(8)}"/>`);
      return nid++;
    });
    if (w.closed) ids.push(ids[0]);
    body.push(
      `  <way id="${100 + i}">\n${ids.map((id) => `    <nd ref="${id}"/>`).join('\n')}\n${Object.entries(w.tags)
        .map(([k, v]) => `    <tag k="${k}" v="${v}"/>`)
        .join('\n')}\n  </way>`,
    );
  });
  const [s, w0] = ll(-400, 400);
  const [n, e] = ll(400, -400);
  return `<?xml version="1.0"?>\n<osm version="0.6">\n  <bounds minlat="${s}" minlon="${w0}" maxlat="${n}" maxlon="${e}"/>\n${nodes.join('\n')}\n${body.join('\n')}\n</osm>`;
}

/** A turned rectangle's corners. */
function rect(cx: number, cz: number, w: number, d: number, angle: number): Array<[number, number]> {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, k]): [number, number] => {
    const lx = (i * w) / 2;
    const lz = (k * d) / 2;
    return [cx + lx * c - lz * s, cz + lx * s + lz * c];
  });
}

const MAP = osmXml([
  // A street grid: two avenues and two streets.
  { pts: [[-300, -300], [-300, 300]], tags: { highway: 'secondary', name: 'Some Avenue' } },
  { pts: [[0, -300], [0, 300]], tags: { highway: 'residential' } },
  { pts: [[-300, 0], [300, 0]], tags: { highway: 'primary', lanes: '4' } },
  { pts: [[-300, -200], [300, -200]], tags: { highway: 'tertiary' } },
  // A freeway along x = 150: ground, then a bridge over the street at z = 0, then ground.
  { pts: [[150, -300], [150, -60]], tags: { highway: 'motorway' } },
  { pts: [[150, -60], [150, 60]], tags: { highway: 'motorway', bridge: 'yes', layer: '1' } },
  { pts: [[150, 60], [150, 300]], tags: { highway: 'motorway' } },
  // A tunnel and a footpath: left out.
  { pts: [[-250, 100], [250, 100]], tags: { highway: 'primary', tunnel: 'yes', layer: '-1' } },
  { pts: [[-250, 120], [250, 120]], tags: { highway: 'footway' } },
  // A lake in a park, a river, a car park.
  { pts: rect(-150, 150, 120, 100, 0), tags: { leisure: 'park' }, closed: true },
  { pts: rect(-150, 150, 40, 30, 0.2), tags: { natural: 'water' }, closed: true },
  { pts: [[-400, 250], [400, 260]], tags: { waterway: 'river', width: '20' } },
  { pts: rect(80, -100, 40, 30, 0), tags: { amenity: 'parking' }, closed: true },
  // Buildings: one turned 30°, a tall one, one on the road, one too small.
  { pts: rect(-150, -100, 40, 20, Math.PI / 6), tags: { building: 'yes', 'building:levels': '3', name: 'Brand Store' }, closed: true },
  { pts: rect(-80, -100, 30, 30, 0), tags: { building: 'office', height: '120' }, closed: true },
  { pts: rect(-150, 2, 30, 20, 0), tags: { building: 'yes' }, closed: true },
  { pts: rect(-200, -60, 4, 4, 0), tags: { building: 'shed' }, closed: true },
]);

describe('reading OpenStreetMap data', () => {
  test('OSM XML: ways with their points and tags, and the bounds', () => {
    const data = parseOsm(MAP);
    expect(data.bounds).not.toBeNull();
    expect(data.ways.length).toBe(17);
    expect(data.ways[2].tags).toEqual({ highway: 'primary', lanes: '4' });
    expect(data.ways[9].coords.length).toBe(5);
  });

  test('Overpass JSON with geometry, and a multipolygon relation', () => {
    const json = JSON.stringify({
      elements: [
        { type: 'way', id: 1, tags: { highway: 'primary' }, geometry: [{ lat: 34.05, lon: -118.25 }, { lat: 34.051, lon: -118.25 }] },
        {
          type: 'relation',
          id: 2,
          tags: { type: 'multipolygon', natural: 'water' },
          members: [{ type: 'way', ref: 9, role: 'outer', geometry: [{ lat: 34.05, lon: -118.25 }, { lat: 34.05, lon: -118.249 }, { lat: 34.049, lon: -118.249 }, { lat: 34.05, lon: -118.25 }] }],
        },
      ],
    });
    const data = parseOsm(json);
    expect(data.ways[0].coords).toEqual([[34.05, -118.25], [34.051, -118.25]]);
    expect(data.relations[0].ways[0].role).toBe('outer');
  });

  test('the Overpass query asks for every kind of thing the importer reads', () => {
    const q = overpassQuery(34, -118.3, 34.1, -118.2);
    for (const k of ['highway', 'building', 'coastline', 'waterway', 'leisure', 'parking']) expect(q).toContain(k);
    expect(q).toContain('out geom;');
  });
});

describe('geometry for the import', () => {
  test('a line leaving and coming back into the map is cut into its parts inside', () => {
    const parts = clipPolyline([[0, 0], [200, 0], [200, 50], [0, 50]], 100);
    expect(parts.length).toBe(2);
    expect(parts[0]).toEqual([[0, 0], [100, 0]]);
    expect(parts[1]).toEqual([[100, 50], [0, 50]]);
  });

  test('a polygon is cut to the map; one outside it vanishes', () => {
    const cut = clipPolygon([[50, 50], [150, 50], [150, 150], [50, 150]], 100);
    expect(cut.length).toBe(4);
    for (const [x, z] of cut) expect(Math.max(Math.abs(x), Math.abs(z))).toBeLessThanOrEqual(100);
    expect(clipPolygon([[150, 150], [160, 150], [160, 160]], 100)).toEqual([]);
  });

  test('simplify keeps corners and drops points on a straight line', () => {
    expect(simplify([[0, 0], [5, 0.1], [10, 0], [10, 10]], 0.5)).toEqual([[0, 0], [10, 0], [10, 10]]);
  });

  test('a box fits a turned rectangle exactly', () => {
    const b = fitBox(rect(10, 20, 40, 20, 0.5))!;
    expect(b.x).toBeCloseTo(10);
    expect(b.z).toBeCloseTo(20);
    expect(Math.max(b.w, b.d)).toBeCloseTo(40);
    expect(Math.min(b.w, b.d)).toBeCloseTo(20);
  });

  test('a coastline across the map closes round its edge on the water side', () => {
    // Running east along z = 50: land on the left (north), the sea on the right (south).
    const [sea] = seaFromCoastline([[[-200, 50], [200, 50]]], 100);
    const zs = sea.map((p) => p[1]);
    expect(Math.min(...zs)).toBeCloseTo(50);
    expect(Math.max(...zs)).toBeCloseTo(100);
    // The other way round, the sea is to the north.
    const [north] = seaFromCoastline([[[200, 50], [-200, 50]]], 100);
    expect(Math.min(...north.map((p) => p[1]))).toBeCloseTo(-100);
  });
});

describe('a level from OpenStreetMap', () => {
  const { level, report } = osmToLevel(parseOsm(MAP), { id: 'osm-test', name: 'OSM Test', halfExtent: 380 });
  const opened = openLevelData(level, 'levels/osm-test/level.json');

  test('validates and bakes, credits OpenStreetMap, and carries no names but those of streets', () => {
    expect(opened.errors).toEqual([]);
    expect(level.attribution).toBe(OSM_ATTRIBUTION);
    expect(JSON.stringify(level)).not.toContain('Brand Store');
    expect(level.roads.paths!.some((p) => p.name === 'Some Avenue')).toBe(true);
    const { roads: _, ...rest } = level;
    expect(JSON.stringify(rest)).not.toContain('Some Avenue');
    expect(level.missions?.[0]).toMatchObject({ kind: 'cruise', start: 'start' });
  });

  test('roads: the classes we drive on, sized by lanes, side streets and freeways by kind; no tunnels or footways', () => {
    const paths = level.roads.paths!;
    expect(report.roads).toBe(paths.length);
    expect(paths.some((p) => p.kind === 'local')).toBe(true);
    expect(paths.filter((p) => p.kind === 'freeway').length).toBe(3);
    expect(paths.some((p) => p.widthM === 16 && p.points.some((q) => q[1] === 0))).toBe(true);
    expect(paths.some((p) => p.points.some((q) => Math.abs(q[1] - 100) < 1 || Math.abs(q[1] - 120) < 1))).toBe(false);
  });

  test('the freeway bridge is raised, ramps down either side, and passes over the street without joining it', () => {
    const bridge = level.roads.paths!.find((p) => p.points.every((q) => (q[2] ?? 0) >= 6))!;
    expect(bridge).toBeDefined();
    expect(report.raisedRoads).toBe(3);
    const nodes = opened.bake!.roadGraph.nodes;
    // No junction where the freeway crosses the street at (150, 0).
    expect(nodes.some((n) => Math.hypot(n.x - 150, n.z) < 2 && (n.y ?? 0) < 1)).toBe(false);
    // Ramps: the freeway's ground ends are on the ground, rising toward the bridge.
    const ramp = level.roads.paths!.find((p) => p.kind === 'freeway' && p.points.some((q) => (q[2] ?? 0) === 0) && p.points.some((q) => (q[2] ?? 0) > 0))!;
    expect(ramp).toBeDefined();
    expect(surfaceAt(opened.bake!, 150, 0, 0)).toBe('asphalt');
  });

  test('water, a river, a park round the lake and a car park', () => {
    const kinds = (level.entities ?? []).map((e) => ('surface' in e ? `${e.kind}:${e.surface}` : 'line' in e ? 'river' : e.kind));
    expect(kinds).toContain('water');
    expect(kinds).toContain('river');
    expect(kinds).toContain('ground:grass');
    expect(kinds).toContain('ground:plaza');
    const bake = opened.bake!;
    expect(surfaceAt(bake, -150, 150, 0)).toBe('water');
    expect(surfaceAt(bake, -195, 150, 0)).toBe('grass');
    expect(surfaceAt(bake, -100, 255, 0)).toBe('water');
    // Where the avenue crosses the river there is a bridge.
    expect(surfaceAt(bake, -300, 255, 0)).toBe('asphalt');
    expect(bake.waterBridges.length).toBeGreaterThan(0);
  });

  test('buildings: boxes of our prefabs turned to their footprints, sized by height; none on a road or too small', () => {
    const buildings = (level.entities ?? []).filter((e) => e.kind === 'building') as Array<{ prefab: string; at: number[]; size: number[]; yawRad?: number }>;
    expect(report.buildings).toBe(2);
    expect(report.buildingsSkipped).toBe(2);
    const turned = buildings.find((b) => Math.abs(b.at[0] + 150) < 1)!;
    expect(turned.prefab).toBe('brick_block');
    expect(turned.size[1]).toBe(13);
    // 30° from +x toward +z is a yaw of -30° (our yaw turns x toward -z).
    expect(Math.abs(turned.yawRad!)).toBeCloseTo(Math.PI / 6, 3);
    expect(Math.max(turned.size[0], turned.size[2])).toBeCloseTo(40, 0);
    const tower = buildings.find((b) => Math.abs(b.at[0] + 80) < 1)!;
    expect(tower.prefab).toBe('glass_tower');
    expect(tower.size[1]).toBe(120);
    // The bake's collider matches the footprint: the turned building's far corner is solid.
    const [cx, cz] = rect(-150, -100, 40, 20, Math.PI / 6)[1];
    const inward = { x: cx + (-150 - cx) * 0.1, z: cz + (-100 - cz) * 0.1 };
    expect(opened.bake!.baseColliders.some((c) => c.kind === 'box' && c.turn && Math.abs(c.turn.cx + 150) < 1 && insideTurned(c, inward.x, inward.z))).toBe(true);
  });

  test('play starts on a street near the middle', () => {
    const start = (level.entities ?? []).find((e) => e.kind === 'marker' && e.id === 'start') as { at: number[] };
    expect(Math.hypot(start.at[0], start.at[2])).toBeLessThan(5);
    expect(surfaceAt(opened.bake!, start.at[0], start.at[2], 0)).toBe('asphalt');
  });
});

function insideTurned(c: { min: { x: number; z: number }; max: { x: number; z: number }; turn?: { cx: number; cz: number; cos: number; sin: number } }, x: number, z: number): boolean {
  const t = c.turn!;
  const dx = x - t.cx;
  const dz = z - t.cz;
  const lx = dx * t.cos - dz * t.sin;
  const lz = dx * t.sin + dz * t.cos;
  const hw = (c.max.x - c.min.x) / 2;
  const hd = (c.max.z - c.min.z) / 2;
  return Math.abs(lx) <= hw && Math.abs(lz) <= hd;
}

describe('the osm:import command', () => {
  test('writes a formatted level file and says what it made', async () => {
    const { mkdtempSync, readFileSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'osm-'));
    writeFileSync(join(dir, 'map.osm'), MAP);
    const out = join(dir, 'level.json');
    const run = Bun.spawnSync(['bun', 'scripts/osmImport.ts', join(dir, 'map.osm'), '--id', 'osm-cli', '--name', 'CLI Test', '--size', '760', '--out', out]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString()).toContain('2 buildings');
    const level = JSON.parse(readFileSync(out, 'utf8'));
    expect(level).toMatchObject({ id: 'osm-cli', name: 'CLI Test', bounds: { halfExtent: 380 }, attribution: OSM_ATTRIBUTION });
    expect(openLevelData(level, 'levels/osm-cli/level.json').errors).toEqual([]);
    // It won't overwrite without --force.
    expect(Bun.spawnSync(['bun', 'scripts/osmImport.ts', join(dir, 'map.osm'), '--id', 'osm-cli', '--out', out]).exitCode).toBe(1);
  });

  test('node ele tags, viaduct/embankment layers, non-leaking crossings, anti-sag, and boundary retention', () => {
    const [nLat, wLon] = ll(-400, -400);
    const [sLat, eLon] = ll(400, 400);
    const pt = (id: number, x: number, z: number, ele?: number) => {
      const [lat, lon] = ll(x, z);
      return ele === undefined
        ? `  <node id="${id}" lat="${lat.toFixed(8)}" lon="${lon.toFixed(8)}"/>`
        : `  <node id="${id}" lat="${lat.toFixed(8)}" lon="${lon.toFixed(8)}">\n    <tag k="ele" v="${ele}"/>\n  </node>`;
    };
    const xml = `<?xml version="1.0"?>
<osm version="0.6">
  <bounds minlat="${sLat}" minlon="${wLon}" maxlat="${nLat}" maxlon="${eLon}"/>
  ${pt(1, -200, 0, 10)}
  ${pt(2, 0, 0, 10)}
  ${pt(3, 200, 0, 10)}
  ${pt(4, 0, -200, 10)}
  ${pt(5, 0, 200, 10)}
  ${pt(6, -150, -300, 10)}
  ${pt(7, -150, -90, 10)}
  ${pt(8, -150, 0, 21)}
  ${pt(9, -150, 90, 21)}
  ${pt(10, -150, 190, 10)}
  ${pt(11, -150, 300, 10)}
  ${pt(12, -300, -200)}
  ${pt(13, -380, -200)}
  ${pt(14, -440, -200)}
  <way id="201">
    <nd ref="1"/><nd ref="2"/><nd ref="3"/>
    <tag k="highway" v="primary"/>
  </way>
  <way id="202">
    <nd ref="4"/><nd ref="2"/><nd ref="5"/>
    <tag k="highway" v="secondary"/>
  </way>
  <way id="203">
    <nd ref="6"/><nd ref="7"/>
    <tag k="highway" v="motorway"/>
  </way>
  <way id="204">
    <nd ref="7"/><nd ref="8"/><nd ref="9"/>
    <tag k="highway" v="motorway"/><tag k="embankment" v="yes"/>
  </way>
  <way id="205">
    <nd ref="9"/><nd ref="10"/><nd ref="11"/>
    <tag k="highway" v="motorway"/>
  </way>
  <way id="206">
    <nd ref="12"/><nd ref="13"/><nd ref="14"/>
    <tag k="highway" v="motorway"/><tag k="layer" v="1"/><tag k="bridge" v="viaduct"/>
  </way>
</osm>`;
    const parsed = parseOsm(xml);
    expect(parsed.ways.find((w) => w.id === 204)?.nodeEles).toEqual([10, 21, 21]);
    const { level: elv } = osmToLevel(parsed, { id: 'osm-ele', name: 'Ele', halfExtent: 380 });
    const paths = elv.roads.paths!;
    // Ground cross-street (ways 201 & 202 at median ground ele = 10m) stays at y = 0.
    const flatStreet = paths.find((p) => (p.kind ?? 'street') === 'street' && p.points.some((q) => Math.abs(q[0] - 200) < 2));
    expect(flatStreet).toBeDefined();
    expect(flatStreet!.points.every((q) => (q[2] ?? 0) === 0)).toBe(true);
    // Way 204 embankment/ele=21m lifts ~11m above ground and ramps smoothly to 0 without leaking to ground cross-street.
    const raised = paths.filter((p) => p.kind === 'freeway' && p.points.some((q) => (q[2] ?? 0) >= 10));
    expect(raised.length).toBeGreaterThan(0);
    // Map-boundary clipped viaduct (way 206 at x <= -380) stays elevated at the boundary instead of plunging to 0.
    const clippedViaduct = paths.find((p) => p.points.some((q) => q[0] <= -360 && Math.abs(q[1] + 200) < 2));
    expect(clippedViaduct).toBeDefined();
    const atBoundary = clippedViaduct!.points.find((q) => q[0] <= -360)!;
    expect(atBoundary[2] ?? 0).toBeGreaterThanOrEqual(6);
  });
});

describe('one-way streets', () => {
  const importWay = (tags: Record<string, string>) =>
    osmToLevel(parseOsm(osmXml([{ pts: [[-300, 0], [300, 0]], tags: { highway: 'primary', ...tags } }])), { id: 'one-way', name: 'One way', halfExtent: 400 }).level.roads.paths![0];

  test('run the way OSM says, whichever way they were drawn', () => {
    const forward = importWay({ oneway: 'yes' });
    expect(forward.oneWay).toBe(true);
    expect(forward.points[0][0]).toBeLessThan(forward.points[1][0]);
    const against = importWay({ oneway: '-1' });
    expect(against.oneWay).toBe(true);
    expect(against.points[0][0]).toBeGreaterThan(against.points[1][0]);
    expect(importWay({}).oneWay).toBeUndefined();
    expect(importWay({ oneway: 'no' }).oneWay).toBeUndefined();
  });
});
