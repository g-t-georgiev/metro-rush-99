import { describe, expect, test } from 'bun:test';
import {
  boundsAroundCenter,
  buildOsmTiles,
  fetchOsmArea,
  fetchOsmTile,
  mergeOsmData,
  OsmMirrorSpec,
} from '../src/editor/osm/osmClient';
import type { OsmData } from '../src/editor/osm/osmData';
import { MAX_RAMP_SLOPE, mergeOsmLevel, OSM_ATTRIBUTION, osmToLevel } from '../src/editor/osm/osmToLevel';
import { openLevelData } from '../src/editor/levelSource';

const SAMPLE_OVERPASS_JSON = (wayId: number) =>
  JSON.stringify({
    elements: [
      {
        type: 'way',
        id: wayId,
        tags: { highway: 'primary' },
        geometry: [
          { lat: 34.05, lon: -118.25 },
          { lat: 34.051, lon: -118.25 },
        ],
      },
    ],
  });

describe('live OSM client: tiling, dedup & failover', () => {
  test('boundsAroundCenter and buildOsmTiles split large boxes into overlapping tiles', () => {
    const b = boundsAroundCenter(34.05, -118.25, 1100);
    const tiles = buildOsmTiles(b, 1000, 50);
    expect(tiles.length).toBeGreaterThanOrEqual(4);
    expect(tiles[0].index).toBe(0);
    // Adjacent tiles overlap so cross-boundary roads stay continuous.
    const row0Col0 = tiles.find((t) => t.row === 0 && t.col === 0)!;
    const row0Col1 = tiles.find((t) => t.row === 0 && t.col === 1)!;
    expect(row0Col0.east).toBeGreaterThan(row0Col1.west);
  });

  test('mergeOsmData deduplicates ways and relations by OSM id keeping the richer geometry', () => {
    const a: OsmData = {
      bounds: { minLat: 34.04, minLon: -118.26, maxLat: 34.05, maxLon: -118.25 },
      ways: [
        { id: 10, coords: [[34.04, -118.25], [34.045, -118.25]], tags: { highway: 'primary' } },
        { id: 11, coords: [[34.04, -118.26], [34.045, -118.26]], tags: { highway: 'secondary' } },
      ],
      relations: [
        { id: 90, tags: { natural: 'water' }, ways: [{ role: 'outer', coords: [[34.04, -118.25], [34.041, -118.25], [34.041, -118.251], [34.04, -118.25]] }] },
      ],
    };
    const b: OsmData = {
      bounds: { minLat: 34.045, minLon: -118.26, maxLat: 34.055, maxLon: -118.24 },
      ways: [
        // Longer version of way 10 should win.
        { id: 10, coords: [[34.04, -118.25], [34.045, -118.25], [34.05, -118.25]], tags: { highway: 'primary' } },
        { id: 12, coords: [[34.05, -118.25], [34.055, -118.25]], tags: { highway: 'residential' } },
      ],
      relations: [
        { id: 90, tags: { natural: 'water' }, ways: [{ role: 'outer', coords: [[34.04, -118.25], [34.041, -118.25], [34.041, -118.251], [34.04, -118.25]] }] },
      ],
    };
    const merged = mergeOsmData([a, b]);
    expect(merged.ways.length).toBe(3);
    expect(merged.ways.find((w) => w.id === 10)!.coords.length).toBe(3);
    expect(merged.relations.length).toBe(1);
    expect(merged.bounds).toEqual({ minLat: 34.04, minLon: -118.26, maxLat: 34.055, maxLon: -118.24 });
  });

  test('fetchOsmTile skips 404 proxy, fails over past 502/429, and respects maxBoxDeg', async () => {
    const calls: string[] = [];
    const mirrors: OsmMirrorSpec[] = [
      { id: 'proxy', label: 'Dev Proxy', kind: 'proxy', url: '/api/dev/osm/live' },
      { id: 'de', label: 'overpass-de', kind: 'overpass', url: 'https://de.example/api/interpreter' },
      { id: 'osm06', label: 'OSM 0.6', kind: 'osm06', url: 'https://osm.example/api/0.6/map', maxBoxDeg: 0.005 },
      { id: 'kumi', label: 'kumi', kind: 'overpass', url: 'https://kumi.example/api/interpreter' },
    ];
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/api/dev/osm/live')) return new Response('not found', { status: 404 });
      if (url.includes('de.example')) return new Response('gateway error', { status: 502 });
      if (url.includes('kumi.example')) {
        return new Response(SAMPLE_OVERPASS_JSON(777), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`unexpected URL ${url}`);
    }) as typeof fetch;

    const bounds = boundsAroundCenter(34.05, -118.25, 800);
    const res = await fetchOsmTile(bounds, {
      mirrors,
      fetchFn: mockFetch,
      useCache: false,
      maxRetriesPerMirror: 1,
      backoffMs: 1,
    });
    expect(res.mirror).toBe('kumi');
    expect(res.cached).toBe(false);
    expect(res.data.ways.map((w) => w.id)).toEqual([777]);
    // Proxy hit once (404 skips retries), de hit twice (1 retry on 502), osm06 skipped (oversized box), kumi succeeded.
    expect(calls.filter((c) => c.includes('/api/dev/osm/live')).length).toBe(1);
    expect(calls.filter((c) => c.includes('de.example')).length).toBe(2);
    expect(calls.some((c) => c.includes('osm.example'))).toBe(false);
    expect(calls.filter((c) => c.includes('kumi.example')).length).toBe(1);
  });

  test('fetchOsmTile honors AbortSignal immediately', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const bounds = boundsAroundCenter(34.05, -118.25, 300);
    await expect(
      fetchOsmTile(bounds, {
        useCache: false,
        signal: ctrl.signal,
        fetchFn: (async () => new Response(SAMPLE_OVERPASS_JSON(1))) as unknown as typeof fetch,
      }),
    ).rejects.toThrow();
  });

  test('fetchOsmArea reports progress across tiles and merges results', async () => {
    let seq = 1;
    const progressEvents: number[] = [];
    const bounds = boundsAroundCenter(34.05, -118.25, 900);
    const res = await fetchOsmArea(bounds, {
      tileSizeM: 900,
      tileOverlapM: 40,
      useCache: false,
      mirrors: [{ id: 'kumi', label: 'kumi', kind: 'overpass', url: 'https://kumi.example/api/interpreter' }],
      fetchFn: (async () => new Response(SAMPLE_OVERPASS_JSON(seq++), { status: 200 })) as unknown as typeof fetch,
      onProgress: (p) => progressEvents.push(p.completedTiles),
    });
    expect(res.tiles).toBeGreaterThanOrEqual(4);
    expect(res.data.ways.length).toBe(res.tiles);
    expect(res.mirrorsUsed).toEqual(['kumi']);
    expect(progressEvents[progressEvents.length - 1]).toBe(res.tiles);
  });
});

describe('elevation interpolation, slope clamping & non-destructive merge', () => {
  const LAT0 = 34.05;
  const LON0 = -118.25;
  const M_PER_LON = 111_320 * Math.cos((LAT0 * Math.PI) / 180);
  const M_PER_LAT = 110_574;
  const ll = (x: number, z: number): [number, number] => [LAT0 - z / M_PER_LAT, LON0 + x / M_PER_LON];

  test('interpolates missing node ele tags and populates diagnostics', () => {
    const data: OsmData = {
      bounds: { minLat: LAT0 - 0.005, minLon: LON0 - 0.005, maxLat: LAT0 + 0.005, maxLon: LON0 + 0.005 },
      ways: [
        {
          id: 1,
          coords: [ll(-200, 0), ll(-100, 15), ll(0, 0), ll(100, 15), ll(200, 0)],
          nodeIds: [1, 2, 3, 4, 5],
          nodeEles: [10, undefined, 20, undefined, 10],
          tags: { highway: 'primary' },
        },
        {
          id: 2,
          coords: [ll(0, -200), ll(0, 200)],
          nodeIds: [6, 7],
          nodeEles: [10, 10],
          tags: { highway: 'secondary' },
        },
      ],
      relations: [],
    };
    const { level, report } = osmToLevel(data, { id: 'ele-interp', name: 'Ele Interp', halfExtent: 300 });
    const mid = level.roads.paths![0].points.find((p) => Math.abs(p[0]) < 1);
    expect(mid?.[2]).toBeGreaterThanOrEqual(9.5);
    const quarter = level.roads.paths![0].points.find((p) => Math.abs(p[0] + 100) < 1);
    // Interpolated halfway between ground (0) and peak (+10).
    expect(quarter?.[2]).toBeCloseTo(5, 0);
    expect(report.diagnostics.maxSlopePct).toBeLessThanOrEqual(MAX_RAMP_SLOPE * 100 + 0.5);
    expect(report.diagnostics.steepSegments).toBe(0);
    expect(openLevelData(level, 'levels/ele-interp/level.json').errors).toEqual([]);
  });

  test('mergeOsmLevel preserves missions, markers, hand-placed props, theme, id and deduplicates overlaps', () => {
    const baseOsm: OsmData = {
      bounds: { minLat: LAT0 - 0.003, minLon: LON0 - 0.003, maxLat: LAT0 + 0.003, maxLon: LON0 + 0.003 },
      ways: [
        { id: 1, coords: [ll(-150, 0), ll(150, 0)], tags: { highway: 'primary' } },
        {
          id: 2,
          coords: [ll(-60, -60), ll(-20, -60), ll(-20, -30), ll(-60, -30), ll(-60, -60)],
          tags: { building: 'yes', height: '20' },
        },
      ],
      relations: [],
    };
    const { level: base } = osmToLevel(baseOsm, { id: 'my-city', name: 'My City', theme: 'sunset-1999', halfExtent: 250 });
    // Add hand-placed mission marker, stunt ramp, and custom mission.
    base.entities!.push(
      { kind: 'marker', id: 'cp1', at: [100, 0, -40], label: 'CP 1' },
      { kind: 'ramp', prefab: 'hazard_ramp', at: [100, 0, -80], size: [6, 3, 12] } as NonNullable<typeof base.entities>[number],
    );
    base.missions = [
      { id: 'my-sprint', title: 'My Sprint', subtitle: 'Keep me', kind: 'checkpoint', start: 'start', checkpoints: ['cp1'] },
    ];

    const incomingOsm: OsmData = {
      bounds: { minLat: LAT0 - 0.005, minLon: LON0 - 0.005, maxLat: LAT0 + 0.005, maxLon: LON0 + 0.005 },
      ways: [
        // Duplicate of way 1.
        { id: 1, coords: [ll(-150, 0), ll(150, 0)], tags: { highway: 'primary' } },
        // New expansion street outside the original box.
        { id: 3, coords: [ll(-350, 120), ll(350, 120)], tags: { highway: 'secondary' } },
        // Duplicate building of way 2.
        {
          id: 2,
          coords: [ll(-60, -60), ll(-20, -60), ll(-20, -30), ll(-60, -30), ll(-60, -60)],
          tags: { building: 'yes', height: '20' },
        },
        // Building colliding with hand-placed ramp at (100, -80) — must be skipped.
        {
          id: 4,
          coords: [ll(85, -95), ll(115, -95), ll(115, -65), ll(85, -65), ll(85, -95)],
          tags: { building: 'yes', height: '14' },
        },
        // Genuinely new building in expanded zone.
        {
          id: 5,
          coords: [ll(-320, -140), ll(-280, -140), ll(-280, -110), ll(-320, -110), ll(-320, -140)],
          tags: { building: 'yes', height: '16' },
        },
        // New park.
        {
          id: 6,
          coords: [ll(200, 200), ll(280, 200), ll(280, 280), ll(200, 280), ll(200, 200)],
          tags: { leisure: 'park' },
        },
      ],
      relations: [],
    };
    const { level: incoming } = osmToLevel(incomingOsm, { id: 'incoming', name: 'Incoming', halfExtent: 450 });
    const { level: merged, diff } = mergeOsmLevel(base, incoming);

    expect(merged.id).toBe('my-city');
    expect(merged.name).toBe('My City');
    expect(merged.theme).toBe('sunset-1999');
    expect(merged.attribution).toContain(OSM_ATTRIBUTION);
    expect(merged.missions).toEqual(base.missions);
    expect(merged.entities!.some((e) => e.kind === 'marker' && e.id === 'cp1')).toBe(true);
    expect(merged.entities!.some((e) => e.kind === 'ramp' && e.prefab === 'hazard_ramp')).toBe(true);
    expect(merged.entities!.filter((e) => e.kind === 'marker' && e.id === 'start').length).toBe(1);
    expect(diff.addedRoads).toBe(1);
    expect(diff.skippedRoads).toBe(1);
    expect(diff.addedBuildings).toBe(1);
    expect(diff.skippedBuildings).toBe(2);
    expect(diff.addedParks).toBe(1);
    expect(diff.oldHalfExtent).toBe(250);
    expect(diff.newHalfExtent).toBe(450);
    expect(openLevelData(merged, 'levels/my-city/level.json').errors).toEqual([]);
  });
});
