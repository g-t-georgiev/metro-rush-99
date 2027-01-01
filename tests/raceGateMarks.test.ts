import { describe, expect, test } from 'bun:test';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { MissionManager, missionsFromLevel } from '@metro/sim/game/missions';
import { GATE_LOOK } from '../src/game/content/gateLook';
import { RaceGateMarks, walledAt } from '../src/game/raceGateMarks';
import { createGateBarMesh, createGatePostMesh } from '../src/engine/gateMesh';

const CITIES = ['midtown', 'chicago'].map((id) => {
  const level = getLevel(id);
  const bake = bakeLevel(level, GAME_CONTENT);
  return { id, city: createCitySim(bake), graph: bake.roadGraph, missions: missionsFromLevel(level) };
});
const RACES = new Set(['blitz', 'checkpoint', 'circuit', 'delivery']);

describe('gates in the world', () => {
  test('show the next checkpoint and the one after it, up to the finish', () => {
    const { graph, missions } = CITIES[0];
    const manager = new MissionManager(missions, graph);
    const marks = new RaceGateMarks(graph, GATE_LOOK.widestCorner);
    const mission = manager.startMissionById('circuit-downtown-gp', 0);
    const count = mission.checkpoints.length;
    const at = { x: mission.spawn.x, y: 0, z: mission.spawn.z };
    const shown = () => marks.update(manager, at, null).map(({ x, z, look }) => [mission.checkpoints.findIndex((c) => c.x === x && c.z === z), look]);
    // Before the start already.
    expect(shown()).toEqual([[0, 'next'], [1, 'after']]);
    const on = (lap: number, checkpointIndex: number) => {
      manager.restore({ ...manager.snapshot(), status: 'active', currentLap: lap, checkpointIndex });
      return shown();
    };
    expect(on(1, count - 1)).toEqual([[count - 1, 'next'], [0, 'after']]);
    expect(on(2, count - 2)).toEqual([[count - 2, 'next'], [count - 1, 'finish']]);
    expect(on(2, count - 1)).toEqual([[count - 1, 'finish']]);
    manager.enterFreeRoam();
    expect(marks.update(manager, at, null)).toEqual([]);
  });

  test('a street race has one at its finish, which does not turn as you drive', () => {
    const { graph, missions } = CITIES[0];
    const manager = new MissionManager(missions, graph);
    manager.enterFreeRoam();
    const marks = new RaceGateMarks(graph, GATE_LOOK.widestCorner);
    const node = graph.nodes.find((n) => n.neighbors.length > 2 && !n.y)!;
    const first = marks.update(manager, { x: node.x + 200, z: node.z }, node);
    expect(first).toMatchObject([{ x: node.x, z: node.z, look: 'finish' }]);
    expect(marks.update(manager, { x: node.x, z: node.z + 90 }, node)).toEqual(first);
  });

  for (const { id, city, graph, missions } of CITIES) {
    test(`${id}: every race's posts stand clear of the lanes they mark and of buildings`, () => {
      const manager = new MissionManager(missions, graph);
      const marks = new RaceGateMarks(graph, GATE_LOOK.widestCorner, (x, z) => walledAt(city.spatialGrid, x, z));
      const inside: string[] = [];
      let posts = 0;
      for (const m of missions.filter((x) => RACES.has(x.kind))) {
        manager.startMissionById(m.id, 0);
        for (let i = 0; i < m.checkpoints.length; i++) {
          manager.restore({ ...manager.snapshot(), status: 'active', checkpointIndex: i });
          const [g] = marks.update(manager, m.spawn, null);
          expect(g.halfWidthM).toBeGreaterThan(4);
          expect(g.halfWidthM).toBeLessThan(30);
          for (const side of [-1, 1]) {
            posts++;
            const [x, z] = [g.x + Math.cos(g.yawRad) * g.halfWidthM * side, g.z - Math.sin(g.yawRad) * g.halfWidthM * side];
            if (walledAt(city.spatialGrid, x, z)) inside.push(`${m.id} ${i} ${side}`);
          }
        }
      }
      expect(posts).toBeGreaterThan(30);
      expect(inside).toEqual([]);
    });
  }

  test('the meshes are one meter each way, so that they can be scaled', () => {
    for (const mesh of [createGatePostMesh(), createGateBarMesh(false), createGateBarMesh(true)]) {
      for (const axis of [0, 1, 2]) {
        const v = mesh.positions.filter((_, i) => i % 3 === axis);
        expect(Math.max(...v) - Math.min(...v)).toBeCloseTo(1, 5);
      }
    }
  });
});
