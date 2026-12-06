import { describe, expect, test } from 'bun:test';
import { ContentFormat, LevelEntity } from '@metro/content';
import { levelWarnings } from '../src/editor/levelWarnings';
import { boxLocalPoint, StaticCollider } from '@metro/sim/engine/physics';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { DEFAULT_LEVEL_ID, getLevel, listLevels } from '@metro/sim/game/content/levels';
import { missionsFromLevel } from '@metro/sim/game/missions';
import { planRoadRoute } from '@metro/sim/game/roadRoute';
import { distanceToSegment } from '../src/editor/osm/geometry';
import { MIDTOWN_LEVEL } from './midtown';

/*
 * Midtown rebuilt from real map data (downtown Los Angeles, OpenStreetMap):
 * the streets, freeway ramps, parks and building footprints come from the
 * import, and the missions, barriers, props and walkers are laid onto it.
 * The original hand-made Midtown stays bundled, hidden, for tests.
 */
const level = getLevel('midtown');
const bake = bakeLevel(level, GAME_CONTENT);
const city = createCitySim(bake);
const missions = missionsFromLevel(level);
const buildings = bake.baseColliders.filter((c) => c.kind === 'box' && c.max.y > 3);

function insideBox(c: StaticCollider, x: number, z: number, pad = 0): boolean {
  if (c.kind !== 'box') return false;
  const p = c.turn ? boxLocalPoint(c.turn, x, z, { x: 0, z: 0 }) : { x, z };
  return p.x > c.min.x - pad && p.x < c.max.x + pad && p.z > c.min.z - pad && p.z < c.max.z + pad;
}
const insideBuilding = (x: number, z: number) => buildings.some((c) => insideBox(c, x, z));

describe('Midtown from real map data', () => {
  test('is the default city, built from OpenStreetMap and crediting it', () => {
    expect(DEFAULT_LEVEL_ID).toBe('midtown');
    expect(level.attribution).toContain('OpenStreetMap contributors');
    expect(level.roads.grid).toBeUndefined();
    expect(level.roads.paths!.length).toBeGreaterThan(200);
    expect(level.roads.paths!.some((p) => p.kind === 'freeway')).toBe(true);
    // The downtown grid runs at an angle, and the buildings turn with it.
    const turned = level.entities.filter((e) => e.kind === 'building' && Math.abs(e.yawRad ?? 0) > 0.1);
    expect(turned.length).toBeGreaterThan(300);
    expect(bake.deckEdges.length).toBeGreaterThan(0);
  });

  test('the original Midtown stays bundled for tests, out of level select', () => {
    expect(MIDTOWN_LEVEL.id).toBe('midtown-classic');
    expect(MIDTOWN_LEVEL.hidden).toBe(true);
    expect(listLevels().map((l) => l.id)).not.toContain('midtown-classic');
    expect(listLevels(GAME_CONTENT, true).map((l) => l.id)).toContain('midtown-classic');
    expect(GAME_CONTENT.get(ContentFormat.Level, 'midtown-classic')).toBeDefined();
  });

  test('keeps the mission ids, so saved wins and unlocks carry over', () => {
    // The old missions first, as they were; the class races came later.
    const old = level.missions.slice(0, MIDTOWN_LEVEL.missions.length);
    expect(old.map((m) => m.id)).toEqual(MIDTOWN_LEVEL.missions.map((m) => m.id));
    expect(old.map((m) => m.kind)).toEqual(MIDTOWN_LEVEL.missions.map((m) => m.kind));
  });

  test('every start and checkpoint is on the street, clear of buildings', () => {
    for (const m of missions) {
      expect([m.id, city.getSurfaceAt(m.spawn.x, m.spawn.z)]).toEqual([m.id, 'asphalt']);
      expect(insideBuilding(m.spawn.x, m.spawn.z)).toBe(false);
      for (const cp of m.checkpoints) {
        expect([m.id, cp.label, city.getSurfaceAt(cp.x, cp.z)]).toEqual([m.id, cp.label, 'asphalt']);
      }
    }
  });

  test('a start faces along its street', () => {
    for (const m of missions) {
      const fx = -Math.sin(m.spawn.yawRad);
      const fz = -Math.cos(m.spawn.yawRad);
      // 15 m ahead is still road.
      expect([m.id, city.getSurfaceAt(m.spawn.x + fx * 15, m.spawn.z + fz * 15)]).toEqual([m.id, 'asphalt']);
    }
  });

  test('the circuit barriers close the side streets but never the race line', () => {
    const circuit = missions.find((m) => m.kind === 'circuit')!;
    expect(bake.circuitColliders.length).toBeGreaterThanOrEqual(8);
    const stops = [circuit.spawn, ...circuit.checkpoints, circuit.checkpoints[0]];
    const line: Array<{ x: number; z: number }> = [circuit.spawn];
    for (let i = 1; i < stops.length; i++) line.push(...planRoadRoute(bake.roadGraph, stops[i - 1].x, stops[i - 1].z, stops[i].x, stops[i].z));
    for (const c of bake.circuitColliders) {
      if (c.kind !== 'box') continue;
      const cx = (c.min.x + c.max.x) / 2;
      const cz = (c.min.z + c.max.z) / 2;
      expect(city.getSurfaceAt(cx, cz)).toBe('asphalt');
      let nearest = Infinity;
      for (let i = 1; i < line.length; i++) nearest = Math.min(nearest, distanceToSegment(cx, cz, [line[i - 1].x, line[i - 1].z], [line[i].x, line[i].z]));
      expect(nearest).toBeGreaterThan(6);
    }
  });

  test('props, and the paths walkers pace, are outside every building', () => {
    const props = level.entities.filter((e): e is Extract<LevelEntity, { kind: 'prop' }> => e.kind === 'prop');
    expect(props.length).toBeGreaterThan(30);
    for (const p of bake.props) expect(insideBuilding(p.x, p.z)).toBe(false);
    const paths = level.population.pedestrians?.paths ?? [];
    expect(paths.length).toBeGreaterThan(10);
    for (const [ax, az, bx, bz] of paths) {
      for (let t = 0; t <= 1; t += 0.1) expect(insideBuilding(ax + (bx - ax) * t, az + (bz - az) * t)).toBe(false);
    }
  });

  test('streets have sidewalks, which walkers keep to and grid roads would cross', () => {
    expect(bake.sidewalkEdges.length).toBeGreaterThan(100);
    expect(bake.sidewalkEdges.every((e) => !e.freeway)).toBe(true);
    const nodes = bake.roadGraph.nodes;
    const e = bake.pathEdges.find((p) => !p.freeway && Math.hypot(nodes[p.b].x - nodes[p.a].x, nodes[p.b].z - nodes[p.a].z) > 80)!;
    const A = nodes[e.a];
    const B = nodes[e.b];
    const len = Math.hypot(B.x - A.x, B.z - A.z);
    const [mx, mz, nx, nz] = [(A.x + B.x) / 2, (A.z + B.z) / 2, -(B.z - A.z) / len, (B.x - A.x) / len];
    expect(city.getSurfaceAt(mx, mz)).toBe('asphalt');
    expect(city.getSurfaceAt(mx + nx * (e.halfWidth + 2), mz + nz * (e.halfWidth + 2))).toBe('sidewalk');
    let onWalk = 0;
    const paths = level.population.pedestrians?.paths ?? [];
    for (const [ax, az, bx, bz] of paths) if (city.getSurfaceAt((ax + bx) / 2, (az + bz) / 2) === 'sidewalk') onWalk++;
    expect(onWalk / paths.length).toBeGreaterThan(0.9);
  });

  test('the editor finds nothing wrong with it', async () => {
    const doc = JSON.parse(await Bun.file(new URL('../content/levels/midtown/level.json', import.meta.url)).text());
    expect(levelWarnings(doc, GAME_CONTENT, bake).map((w) => w.message)).toEqual([]);
  });
});
