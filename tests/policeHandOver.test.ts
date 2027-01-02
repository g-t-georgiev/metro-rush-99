import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { inTeam } from '@metro/sim/ecs/police/desks/teamDesk';
import { vec3 } from '@metro/sim/engine/math';
import { roadEdgeKey } from '@metro/sim/game/roadNetwork';
import { planRoadRoute } from '@metro/sim/game/roadRoute';
import { DT, edges, nodeAt, nodes, setup } from './policeGrid';

const graph = { nodes, edges };
const key = (a: [number, number], b: [number, number]) => roadEdgeKey(nodeAt(...a).id, nodeAt(...b).id);

describe('ways round a jam', () => {
  const way = (tolls: ReadonlyMap<number, number>) =>
    planRoadRoute(graph, 0, 340, 0, -60, 1, { from: 0, to: 0, tolls, going: { x: 0, z: -1, turnRoundM: 100 } }).map(({ x, z }) => [x, z]);

  test('a road with a toll is left out if the way round is not that much longer', () => {
    const straight = way(new Map());
    expect(straight.every(([x]) => x === 0)).toBe(true);
    const round = way(new Map([[key([0, 200], [0, 100]), 250]]));
    expect(round.some(([x]) => x !== 0)).toBe(true);
    // Round the block is 200 m more.
    expect(way(new Map([[key([0, 200], [0, 100]), 150]]))).toEqual(straight);
  });
});

/** Three cops right behind a player who drives up their street. */
function chase() {
  const s = setup();
  const cops = [356, 366, 376].map((z) => s.addCop(0, z));
  return { ...s, cops };
}

describe('roads that are hard to get through', () => {
  test('a queue of cars, a wreck and a roadblock count, two cars at a light do not, and it ends with the chase', () => {
    const { world, police, drive, cops } = chase();
    const { jams } = police.tuning;
    const stand = (x: number, z: number, from: [number, number], to: [number, number]) => {
      const id = world.createEntity();
      const body = { position: vec3.create(x, 0.7, z), velocity: vec3.create(), mass: 1400, radius: 1.7, stunTimer: 0, headingRad: 0 };
      world
        .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(body, null))
        .addComponent(id, ActiveComponent, new ActiveComponent(true))
        .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(nodeAt(...from).id, nodeAt(...to).id))
        .addComponent(id, TrafficBrainComponent, new TrafficBrainComponent('buggy98', 12));
    };
    for (let i = 0; i < jams.fromCars; i++) stand(4, 180 - i * 8, [0, 200], [0, 100]);
    for (let i = 0; i < jams.fromCars - 1; i++) stand(104, 180 - i * 8, [100, 200], [100, 100]);
    const wreck = cops[2];
    Object.assign(wreck.body.position, { x: 150, z: 200 });
    wreck.brain.wrecked = true;
    drive(0.1, [0, -20]);
    const { tolls } = police.state;
    expect(tolls.get(key([0, 200], [0, 100]))).toBe(jams.fromCars * jams.carM);
    expect(tolls.has(key([100, 200], [100, 100]))).toBe(false);
    expect(tolls.get(key([100, 200], [200, 200]))).toBe(jams.wreckM);
    for (const { brain } of cops) brain.order = { ...brain.order, job: 'patrol' };
    police.standDown(5);
    drive(0.1, [0, -20]);
    expect(police.state.tolls.size).toBe(0);
  });
});

describe('a cop who is stuck', () => {
  test('says so once, loses its part to another for a while, and gets one again after that', () => {
    const { police, drive, cops, reports } = chase();
    const { stuck } = police.tuning;
    drive(2, [0, -20]);
    const caught = cops.find(({ id }) => id === police.state.tail)!;
    expect(caught).toBeDefined();
    const at = { ...caught.body.position };
    const held = () => {
      Object.assign(caught.body.position, at);
      vec3.set(caught.body.velocity, 0, 0, 0);
    };
    // The player goes round and round nearby, so that it is never too far off.
    let sec = 0;
    while (caught.brain.outSec === 0 && sec < 10) {
      drive(DT, [0, sec % 2 < 1 ? 16 : -16], held);
      sec += DT;
    }
    expect(sec).toBeGreaterThan(stuck.afterSec - 0.1);
    expect(sec).toBeLessThan(stuck.afterSec + 1);
    drive(0.5, [0, -16], held);
    expect(inTeam(police.state, caught.id)).toBe(false);
    // Another one has its part now.
    expect(caught.brain.role).toBe('blocker');
    expect(cops.filter(({ brain }) => brain.role === 'primary').map(({ id }) => id)).toEqual([expect.any(Number)]);
    expect(caught.brain.chasing).toBe(true);
    expect(reports.filter((r) => r === 'stuck')).toHaveLength(1);
    drive(stuck.restSec, [0, 0.1]);
    expect(caught.brain.outSec).toBe(0);
  });

  test('one that stands on purpose is not stuck', () => {
    const { police, drive, cops, reports } = chase();
    drive(2, [0, -20]);
    drive(police.tuning.stuck.afterSec * 3, [0, 0]);
    expect(cops.every(({ brain }) => brain.outSec === 0)).toBe(true);
    expect(reports).not.toContain('stuck');
  });
});
