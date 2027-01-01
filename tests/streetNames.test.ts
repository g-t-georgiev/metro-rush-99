import { describe, expect, test } from 'bun:test';
import type { CityRoadGraph } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { addRoadPaths, type RoadPathSpec } from '@metro/sim/game/roadNetwork';
import { briefStreet, placeWords, saidStreet, StreetNames } from '@metro/sim/game/streetNames';
import { parseOsm } from '../src/editor/osm/osmData';
import { osmToLevel, streetNameOf } from '../src/editor/osm/osmToLevel';
import { namesFor } from '../scripts/levels/nameRoads';

/** Spring runs north-south; 5th and 6th cross it, a lane without a name leaves it between them, and a freeway passes over. */
const PATHS: RoadPathSpec[] = [
  { points: [[0, -300], [0, 300]], widthM: 16, name: 'South Spring Street' },
  { points: [[-300, -100], [300, -100]], widthM: 16, name: 'West 5th Street' },
  { points: [[-300, 100], [300, 100]], widthM: 16, name: 'West 6th Street' },
  { points: [[0, 40], [150, 40]], widthM: 8 },
  { points: [[-300, 0, 7], [300, 0, 7]], widthM: 16, kind: 'freeway', name: 'Harbor Freeway' },
];
function streets(paths: RoadPathSpec[]): StreetNames {
  const graph: Pick<CityRoadGraph, 'nodes'> & { edges: NonNullable<CityRoadGraph['edges']> } = { nodes: [], edges: [] };
  addRoadPaths(graph.nodes, graph.edges, paths);
  return new StreetNames(graph);
}

describe('where a place is, in words', () => {
  const city = streets(PATHS);
  const say = (x: number, z: number, y = 0, brief = false) => {
    const place = city.placeAt(x, y, z);
    return place && placeWords(place, brief);
  };

  test('on a street near the next crossing by road, or right at one', () => {
    expect(say(2, -60)).toBe('on Spring Street near 5th Street');
    expect(say(2, 70, 0, true)).toBe('on Spring near 6th');
    expect(say(-200, -98)).toBe('on 5th Street near Spring Street');
    expect(say(3, -95)).toBe('at Spring Street and 5th Street');
  });

  test('a road without a name: near the nearest crossing that has two', () => {
    expect(say(120, 40)).toBe('near Spring Street and 6th Street');
    // On no road at all.
    expect(say(60, -70)).toBe('near Spring Street and 5th Street');
  });

  test('up on the freeway is not on the street below it', () => {
    expect(say(0, 0, 7)).toBe('on the Harbor Freeway');
    expect(say(0, 0)).toMatch(/^on Spring Street near /);
  });

  test('Hope Place does not say where on Hope Street it is', () => {
    const hope = streets([{ points: [[0, -300], [0, 300]], widthM: 16, name: 'South Hope Street' }, { points: [[0, 0], [200, 0]], widthM: 8, name: 'Hope Place' }, { points: [[-200, 200], [200, 200]], widthM: 16, name: 'West 4th Street' }]);
    expect(placeWords(hope.placeAt(0, 0, 5)!)).toBe('on Hope Street near 4th Street');
  });

  test('a city without names has no words for a place', () => {
    expect(streets(PATHS.map(({ name: _, ...p }) => p)).placeAt(0, 0, 0)).toBeNull();
  });
});

test('names as people say them', () => {
  expect(['South Spring Street', 'West Ida B. Wells Drive', 'West Street', 'North Avenue', 'West North Avenue', 'South Broadway'].map(saidStreet)).toEqual(['Spring Street', 'Ida B. Wells Drive', 'West Street', 'North Avenue', 'North Avenue', 'Broadway']);
  expect(['South Spring Street', 'East Upper Wacker Drive', 'West North Avenue', 'North State Street', 'South Broadway', 'East South Water Street'].map((n) => briefStreet(saidStreet(n)))).toEqual(['Spring', 'Upper Wacker', 'North Avenue', 'State Street', 'Broadway', 'South Water']);
});

describe('names from the map', () => {
  const way = (id: number, tags: Record<string, string>, geometry: [number, number][]) => ({ type: 'way', id, tags, geometry: geometry.map(([lat, lon]) => ({ lat, lon })) });
  const data = parseOsm(JSON.stringify({ elements: [
    way(1, { highway: 'secondary', name: 'South Spring Street' }, [[34.045, -118.25], [34.049, -118.25]]),
    way(2, { highway: 'footway', name: 'Shop Arcade' }, [[34.045, -118.2501], [34.049, -118.2501]]),
    way(3, { highway: 'residential' }, [[34.047, -118.252], [34.047, -118.248]]),
    way(4, { building: 'retail', name: 'Some Store' }, [[34.046, -118.2495], [34.0462, -118.2495], [34.0462, -118.249], [34.046, -118.2495]]),
  ] }));

  test('an import names its streets, and nothing else', () => {
    const { level } = osmToLevel(data, { id: 'test-town', name: 'Test Town', halfExtent: 300, centerLat: 34.047, centerLon: -118.25 } as Parameters<typeof osmToLevel>[1]);
    expect(level.roads.paths?.map((p) => p.name)).toEqual(['South Spring Street', undefined]);
    const { roads: _, ...rest } = level;
    expect(JSON.stringify(rest)).not.toContain('Some Store');
  });

  test('a freeway without a name goes by its number', () => {
    expect(streetNameOf({ highway: 'motorway', ref: 'I 110;CA 110' })).toBe('I 110');
    expect(streetNameOf({ highway: 'secondary', ref: '400 S' })).toBeUndefined();
  });

  test('roads already in a level find theirs, also with their ends moved', () => {
    const roads = [
      { points: [[2, 180], [1, -180]] as [number, number][], kind: 'street' as const, widthM: 16, curveRadiusM: 0 },
      { points: [[-150, 1], [150, 0]] as [number, number][], kind: 'local' as const, widthM: 10, curveRadiusM: 0 },
      { points: [[250, -200], [250, 200]] as [number, number][], kind: 'local' as const, widthM: 10, curveRadiusM: 0 },
    ];
    expect(namesFor(roads, data, [34.047, -118.25])).toEqual(['South Spring Street', '', null]);
  });
});

describe('the two cities', () => {
  const graphs = Object.fromEntries(['midtown', 'chicago'].map((id) => [id, bakeLevel(getLevel(id), GAME_CONTENT).roadGraph]));
  /** What is said of each crossing, by the node there. */
  const crossings = (id: string): Set<string> => {
    const { nodes, edges = [] } = graphs[id];
    const at = nodes.map(() => new Set<string>());
    for (const e of edges) if (e.name) for (const n of [e.a, e.b]) at[n].add(saidStreet(e.name));
    return new Set(at.filter((names) => names.size > 1).map((names) => [...names].sort().join(' / ')));
  };

  test('real streets cross where they do', () => {
    for (const c of ['5th Street / Spring Street', '7th Street / Grand Avenue', 'Figueroa Street / Wilshire Boulevard']) expect(crossings('midtown')).toContain(c);
    for (const c of ['Lake Street / State Street', 'Jackson Boulevard / Michigan Avenue', 'Clark Street / Washington Street']) expect(crossings('chicago')).toContain(c);
  });

  test('nearly every street has its name, out to the edge, and none is that of a business', () => {
    for (const id of ['midtown', 'chicago']) {
      const paths = getLevel(id).roads.paths ?? [];
      // Most ramps of the freeways have no name on the map either.
      const streets = paths.filter((p) => p.kind !== 'freeway');
      const lengthOf = (of: typeof paths) => of.reduce((sum, { points }) => sum + points.reduce((m, q, i) => m + (i ? Math.hypot(q[0] - points[i - 1][0], q[1] - points[i - 1][1]) : 0), 0), 0);
      expect(lengthOf(streets.filter((p) => p.name)) / lengthOf(streets)).toBeGreaterThan(0.95);
      for (const p of paths) expect(p.name ?? '').not.toMatch(/Live Way|Merchandise|Lanes?$/);
    }
  });

  test('numbered streets go up from north to south in Midtown', () => {
    const { nodes, edges = [] } = graphs.midtown;
    /** How far along the avenues (they run north-east to south-west) a street is where Hill Street crosses it. */
    const along = ['4th', '5th', '6th', '7th', '8th', '9th'].map((nth) => {
      const on = (name: string) => new Set(edges.filter((e) => e.name && saidStreet(e.name) === name).flatMap((e) => [e.a, e.b]));
      const hill = on('Hill Street');
      const id = [...on(`${nth} Street`)].find((n) => hill.has(n))!;
      return nodes[id].z - nodes[id].x;
    });
    expect(along).toEqual([...along].sort((a, b) => a - b));
  });
});

test('a name changes nothing about the roads', () => {
  const lay = (paths: RoadPathSpec[]) => {
    const [nodes, edges] = [[], []] as [CityRoadGraph['nodes'], NonNullable<CityRoadGraph['edges']>];
    addRoadPaths(nodes, edges, paths);
    return { nodes, edges: edges.map(({ name: _, ...e }) => e) };
  };
  expect(lay(PATHS)).toEqual(lay(PATHS.map(({ name: _, ...p }) => p)));
});
