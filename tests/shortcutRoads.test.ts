import { describe, expect, test } from 'bun:test';
import { bakeLevel, type CityRoadGraph, type CityRoadNode } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { drivingRules } from '@metro/sim/game/content/drivingRules';
import { getLevel } from '@metro/sim/game/content/levels';
import { missionsFromLevel } from '@metro/sim/game/missions';
import { raceCourse } from '@metro/sim/game/raceGates';
import { type CityRoadEdge, roadEdgeKey } from '@metro/sim/game/roadNetwork';
import { planRoadRoute } from '@metro/sim/game/roadRoute';
import { shortcutFaults } from '@metro/sim/game/shortcutFaults';
import { roadsFor, usesShortcut } from '@metro/sim/game/shortcutRoads';
import { layShortcuts, onShortcut, type Shortcut, type ShortcutPoint } from '@metro/sim/game/shortcuts';
import { legsByShortcut, legsDriven } from '@metro/sim/sim/raceLine';

const GROUND = { from: 0, to: 0 };

/** Three sides of a square 200 m wide: from (0, 0) north, east and south again. */
const square = (): CityRoadGraph => ({
  nodes: [
    { id: 0, x: 0, z: 0, neighbors: [1], trafficOut: [1] },
    { id: 1, x: 0, z: -200, neighbors: [0, 2], trafficOut: [2] },
    { id: 2, x: 200, z: -200, neighbors: [1, 3], trafficOut: [1, 3] },
    { id: 3, x: 200, z: 0, neighbors: [2], trafficOut: [2] },
  ] as CityRoadNode[],
  edges: [[0, 1], [1, 2], [2, 3]].map(([a, b]) => ({ a, b, halfWidth: 8 })) as CityRoadEdge[],
});
const laid = (graph: CityRoadGraph, ...points: ShortcutPoint[]): Shortcut[] => layShortcuts(graph, [{ points }]).filter((s) => s !== null);
const ACROSS = [{ x: 7, z: -50 }, { x: 100, z: -80 }, { x: 193, z: -50 }];

describe('a way across open ground', () => {
  test('is only for who may use it, and not while the streets are closed', () => {
    const roadGraph = square();
    const city = { roadGraph, shortcuts: laid(roadGraph, ...ACROSS) };
    for (const kind of ['traffic', 'patrol', 'tail', 'off-duty'] as const) expect(roadsFor(city, drivingRules(kind))).toBe(roadGraph);
    for (const kind of ['chase', 'hunt', 'racer', 'rival'] as const) {
      expect(roadsFor(city, drivingRules(kind)).nodes.length).toBeGreaterThan(4);
      expect(roadsFor({ ...city, circuitActive: true }, drivingRules(kind))).toBe(roadGraph);
    }
  });

  test('leaves the city’s own roads and their numbers as they are', () => {
    const roadGraph = square();
    const before = JSON.stringify(roadGraph);
    const roads = roadsFor({ roadGraph, shortcuts: laid(roadGraph, ...ACROSS) }, drivingRules('racer'));
    expect(JSON.stringify(roadGraph)).toBe(before);
    roadGraph.nodes.forEach((n, i) => expect(roads.nodes[i]).toMatchObject({ id: n.id, x: n.x, z: n.z }));
    // A road cut in two stays one-way in both parts.
    const cut = roads.nodes.find((n) => n.id > 3 && n.x === 0 && n.z === -50)!;
    expect(cut.trafficOut).toContain(1);
    expect(cut.trafficOut).not.toContain(0);
  });

  test('is taken where it saves more than it costs, and a way without one knows nothing of it', () => {
    const roadGraph = square();
    const roads = roadsFor({ roadGraph, shortcuts: laid(roadGraph, ...ACROSS) }, drivingRules('racer'));
    const way = (shortcutM: number) => planRoadRoute(roads, 0, -5, 200, -5, 1, { ...GROUND, shortcutM }).map((p) => p.node);
    const ids = (w: (number | undefined)[]): number[] => w.flatMap((n) => (n === undefined ? [] : [n]));
    expect(usesShortcut(roads, ids(way(40)))).toBe(true);
    expect(way(400)).toEqual(planRoadRoute(roadGraph, 0, -5, 200, -5, 1, GROUND).map((p) => p.node));
  });

  test('a jam on a road that a shortcut cuts in two counts as much as on the whole one', () => {
    const roadGraph = square();
    const roads = roadsFor({ roadGraph, shortcuts: laid(roadGraph, ...ACROSS) }, drivingRules('racer'));
    const { partOf } = roads.ways!;
    const parts = [...partOf.values()].filter((p) => p.road === roadEdgeKey(0, 1));
    expect(parts).toHaveLength(2);
    expect(parts.reduce((sum, p) => sum + p.share, 0)).toBeCloseTo(1, 9);
    // Round the square is about 300 m more than across it.
    const round = (jamM: number) => planRoadRoute(roads, 0, -5, 200, -5, 1, { ...GROUND, shortcutM: 350, going: { x: 0, z: -1, turnRoundM: 0 }, tolls: new Map([[roadEdgeKey(0, 1), jamM]]) }).some((p) => p.node === 1);
    expect(round(0)).toBe(true);
    expect(round(300)).toBe(false);
  });
});

describe.each(['midtown', 'chicago'])('%s', (id) => {
  const level = getLevel(id);
  const city = createCitySim(bakeLevel(level, GAME_CONTENT));

  test('cars can drive every shortcut', () => {
    expect(level.roads.shortcuts!.length).toBeGreaterThan(10);
    expect(city.shortcuts).toHaveLength(level.roads.shortcuts!.length);
    expect(shortcutFaults(city.bake, level.roads.shortcuts!).filter((f) => f !== null)).toEqual([]);
  });

  test('no gate of a race and no start of a mission is on one', () => {
    for (const m of missionsFromLevel(level)) for (const p of [m.spawn, ...m.checkpoints]) expect(onShortcut(city.shortcuts, p.x, p.z), `${m.id} at ${p.x}, ${p.z}`).toBe(false);
  });

  test('without them every way by road is the same as on the city’s own roads', () => {
    const { nodes } = city.roadGraph;
    const roads = roadsFor(city, drivingRules('racer'));
    for (let i = 0; i < 60; i++) {
      const [a, b] = [nodes[(i * 7919) % nodes.length], nodes[(i * 104729 + 13) % nodes.length]];
      const way = (graph: CityRoadGraph) => planRoadRoute(graph, a.x, a.z, b.x, b.z, 1, { from: a.y ?? 0, to: b.y ?? 0, shortcutM: 1e6 }).map((p) => p.node);
      expect(way(roads)).toEqual(way(city.roadGraph));
    }
  });

  test('a rival’s way by one is shorter than the course by as much as its rules ask', () => {
    const rules = drivingRules('rival');
    for (const m of missionsFromLevel(level).filter((r) => r.hasRivals && r.kind === 'checkpoint')) {
      const course = raceCourse(m, city.roadGraph);
      const legs = legsDriven(course);
      legsByShortcut(city, course, m.spawn, rules).forEach((leg, i) => {
        expect(leg[leg.length - 1]).toMatchObject({ x: legs[i].points[legs[i].points.length - 1].x });
        if (leg === legs[i].points) return;
        const lengthM = leg.reduce((sum, p, k) => (k === 0 ? 0 : sum + Math.hypot(p.x - leg[k - 1].x, p.z - leg[k - 1].z)), 0);
        expect(lengthM + (rules.shortcuts as number)).toBeLessThanOrEqual(legs[i].lengthM);
      });
    }
  });
});
