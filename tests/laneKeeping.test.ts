import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, PoliceBrainComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import type { CityRoadGraph, CityRoadNode } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import { getLevel } from '@metro/sim/game/content/levels';
import { backToLane, noseToNose, placeOnRoad, shouldTurnAbout } from '@metro/sim/game/laneKeeping';
import { buildEdgeLookup, roadEdgeKey } from '@metro/sim/game/roadNetwork';
import { signalLight } from '@metro/sim/game/trafficRules';
import { boundForExits } from '@metro/sim/game/townExits';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
const EAST = -Math.PI / 2;
const WEST = Math.PI / 2;

describe('the rules for getting back into lane', () => {
  // A street along x: traffic heading east keeps to the south of its middle (+z).
  const graph = { nodes: [{ id: 0, x: 0, z: 0, neighbors: [1] }, { id: 1, x: 100, z: 0, neighbors: [0] }] } as CityRoadGraph;
  const [a, b] = graph.nodes;
  const street = { a: 0, b: 1, halfWidth: 8, path: true };
  const lane = { returnMs: 8, returnAimM: 7, noseM: 1.2 };

  test('a place on the road counts from its start and to its right', () => {
    expect(placeOnRoad(a, b, { x: 30, z: 4 }, EAST)).toMatchObject({ along: 30, right: 4, length: 100 });
    expect(placeOnRoad(b, a, { x: 30, z: 4 }, EAST)).toMatchObject({ along: 70, right: -4 });
  });

  test('only a car over the middle of a two-way road is held to the way back', () => {
    expect(backToLane(street, a, b, { x: 30, z: -3 }, lane)).toEqual({ speedMs: 8, aimM: 7 });
    expect(backToLane(street, a, b, { x: 30, z: 3 }, lane)).toBeNull();
    expect(backToLane({ ...street, oneWay: true }, a, b, { x: 30, z: -3 }, lane)).toBeNull();
  });

  test('a car facing back drives on that way, but not at a junction, off the road or against a one-way', () => {
    const turns = (x: number, z: number, heading: number, ways = [0], edge: object = street) => shouldTurnAbout(graph, edge as typeof street, 0, 1, ways, { x, z }, heading);
    expect(turns(50, -4, WEST)).toBe(true);
    expect(turns(50, 4, EAST)).toBe(false);
    expect(turns(8, -4, WEST)).toBe(false);
    expect(turns(50, -12, WEST)).toBe(false);
    expect(turns(50, -4, WEST, [])).toBe(false);
    expect(turns(50, -4, WEST, [0], { ...street, oneWay: true })).toBe(false);
  });
});

describe('a road that bends', () => {
  test('is drawn in short pieces, and a car facing back turns on those too', () => {
    const nodes = [0, 13, 26, 39].map((x, id) => ({ id, x, z: 0, neighbors: [id - 1, id + 1].filter((n) => n >= 0 && n < 4) })) as CityRoadNode[];
    const piece = { a: 1, b: 2, halfWidth: 4, path: true };
    expect(shouldTurnAbout({ nodes } as CityRoadGraph, piece, 1, 2, [1, 3], { x: 19, z: -2 }, WEST)).toBe(true);
    expect(shouldTurnAbout({ nodes } as CityRoadGraph, piece, 1, 2, [1, 3], { x: 19, z: 2 }, EAST)).toBe(false);
  });
});

describe('two cars nose to nose', () => {
  const car = (x: number, z: number, headingRad: number) => ({ x, z, headingRad, y: 0.6, halfLength: 2.2, halfWidth: 1 });
  const me = car(0, 0, 0);
  test('are found when they face each other bumper to bumper', () => {
    expect(noseToNose(me, [me, car(0.5, -5, Math.PI)], 1.2)).toBe(true);
  });
  test('are not those further off, beside, behind, going the same way or on another level', () => {
    const others = [car(0, -6, Math.PI), car(2.5, -5, Math.PI), car(0, 5, Math.PI), car(0, -5, 0), car(0, -5, Math.PI / 2), { ...car(0, -5, Math.PI), y: 6 }];
    for (const o of others) expect(noseToNose(me, [o], 1.2)).toBe(false);
  });
});

for (const id of ['midtown', 'chicago']) {
  test(`cars and patrolling cops pushed over the road in ${id} return to their own side`, () => {
    const sim = new Simulation({ level: getLevel(id), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.startMission(getLevel(id).missions.find((m) => m.kind === 'cruise')!.id);
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    const { nodes, edges } = sim.city.roadGraph;
    const roads = buildEdgeLookup(edges!);
    const place = (car: number) => {
      const { body } = sim.ecs.requireComponent(car, KinematicBodyComponent);
      const { currentNodeId: from, targetNodeId: to } = sim.ecs.requireComponent(car, RouteFollowerComponent);
      const road = roads.get(roadEdgeKey(from, to));
      return road && { body, road, from: nodes[from], to: nodes[to], ...placeOnRoad(nodes[from], nodes[to], body.position, body.headingRad) };
    };
    const kinds = [TrafficBrainComponent, PoliceBrainComponent];
    const pushed = new Map<number, { sec: number; back: boolean; atSec: number; from: string }>();
    const slow: string[] = [];
    const count = [0, 0];
    for (let i = 0; i < 60 / DT; i++) {
      sim.step(DT);
      kinds.forEach((kind, k) => {
        for (const car of sim.ecs.query(kind, KinematicBodyComponent, RouteFollowerComponent, ActiveComponent)) {
          const cop = sim.ecs.getComponent(car, PoliceBrainComponent);
          const at = place(car);
          if (!at || !sim.ecs.requireComponent(car, ActiveComponent).active || cop?.chasing || cop?.standby) continue;
          const push = pushed.get(car);
          if (push) {
            push.back ||= at.right > 0 && at.facing > 0.5;
            // One that came back only as far as the stop line by the time it is red has to wait there.
            const atRed = Math.hypot(at.body.velocity.x, at.body.velocity.z) < 0.5 && signalLight(at.to, at.from.id, sim.elapsedTime) !== 'green';
            if (!push.back && !atRed) push.sec += DT;
            if (push.sec > 8) slow.push(push.from);
            // A cop has another go: there are few of them.
            if (push.back && cop && i * DT > push.atSec + 10) pushed.delete(car);
          } else if (i > 120 && i < 45 / DT && !at.road.oneWay && at.along > 20 && at.length - at.along > 30 && at.right > 1 && Math.hypot(at.body.velocity.x, at.body.velocity.z) > 4) {
            // Well over the middle, and turned: a little, sideways or right round.
            const over = -(at.right + 2.6);
            at.body.position.x += (-(at.to.z - at.from.z) / at.length) * over;
            at.body.position.z += ((at.to.x - at.from.x) / at.length) * over;
            at.body.headingRad += [0.5, -0.5, 1.6, Math.PI][pushed.size % 4];
            pushed.set(car, { sec: 0, back: false, atSec: i * DT, from: `${car} at ${at.body.position.x.toFixed(0)}, ${at.body.position.z.toFixed(0)}` });
            count[k]++;
          }
        }
      });
    }
    expect(count[0]).toBeGreaterThan(20);
    expect(count[1]).toBeGreaterThan(0);
    // Only one that comes up behind a queue at a red light takes longer: it waits there for its place.
    expect(new Set(slow).size).toBeLessThan(3);
    expect(Math.max(...[...pushed.values()].map((p) => p.sec))).toBeLessThan(15);
    expect([...pushed.values()].filter((p) => !p.back)).toEqual([]);
  }, 30_000);
}

describe('a driver pushed past the turn they meant to take', () => {
  /** Puts a driver who comes from `a` to `at` and means to go on to `meant` 25 m into the road to `to` instead, and gives their route after `sec`. */
  function pushed(sim: Simulation, a: number, at: number, meant: number, to: number, sec: number): RouteFollowerComponent {
    const { nodes } = sim.city.roadGraph;
    const [id] = sim.ecs.query(TrafficBrainComponent, RouteFollowerComponent, KinematicBodyComponent, ActiveComponent).filter((car) => sim.ecs.requireComponent(car, ActiveComponent).active && !sim.ecs.getComponent(car, ParkedCarComponent)?.parked);
    const route = sim.ecs.requireComponent(id, RouteFollowerComponent);
    Object.assign(route, { prevNodeId: -1, currentNodeId: a, targetNodeId: at });
    route.goOnTo(meant);
    const kin = sim.ecs.requireComponent(id, KinematicBodyComponent);
    const len = Math.hypot(nodes[to].x - nodes[at].x, nodes[to].z - nodes[at].z);
    const [ux, uz] = [(nodes[to].x - nodes[at].x) / len, (nodes[to].z - nodes[at].z) / len];
    Object.assign(kin.body.position, { x: nodes[at].x + ux * 25 - uz * 3, z: nodes[at].z + uz * 25 + ux * 3 });
    Object.assign(kin.body.velocity, { x: ux * 6, z: uz * 6 });
    kin.body.headingRad = Math.atan2(-ux, -uz);
    kin.capturePrev();
    for (let i = 0; i < sec / DT; i++) sim.step(DT);
    return route;
  }

  const start = (): Simulation => {
    const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.leaveEvent();
    for (let i = 0; i < 30; i++) sim.step(DT);
    return sim;
  };

  test('goes on along the road they are in now, at once', () => {
    // From the south into the crossing at (58, 77): meant to turn into the street to 286, pushed on into the one to 284.
    const route = pushed(start(), 369, 283, 286, 284, 0.2);
    expect([route.currentNodeId, route.targetNodeId]).toEqual([283, 284]);
  });

  test('but turns round where it only leads to a gate that stays shut', () => {
    const { gate: lifts } = STREET_RULES.exits;
    Object.assign(STREET_RULES.exits, { gate: false });
    const sim = start();
    const { nodes } = sim.city.roadGraph;
    const gates = nodes.filter((n) => n.trafficOut?.length === 0 && n.neighbors.length === 1 && (n.y ?? 0) < 0.3);
    // One with another street beside it at the last junction.
    const gate = gates.find((n) => (nodes[n.neighbors[0]].trafficOut?.length ?? 0) > 1 && Math.hypot(nodes[n.neighbors[0]].x - n.x, nodes[n.neighbors[0]].z - n.z) > 50)!;
    const at = nodes[gate.neighbors[0]];
    const meant = at.trafficOut!.find((n) => n !== gate.id)!;
    const from = at.neighbors.find((n) => n !== gate.id && n !== meant)!;
    // The player waits at the gate, so nobody can leave by it.
    sim.settleAtPose(gate.x + 12, gate.z, 0, undefined, false);
    const route = pushed(sim, from, at.id, meant, gate.id, 0.2);
    Object.assign(STREET_RULES.exits, { gate: lifts });
    expect([route.currentNodeId, route.targetNodeId, route.nextNodeId]).toEqual([gate.id, at.id, meant]);
  });
});

describe('one-way roads out of town', () => {
  const node = (id: number, trafficOut: number[]): CityRoadNode => ({ id, x: id * 50, z: 0, neighbors: trafficOut, trafficOut });

  test('a road counts as leading out when there is nowhere else to go without turning round', () => {
    // 0 forks to 1 (then 2, out of town) and 3; the two-way street 3-4 ends at 4, which goes only out by 5.
    const nodes = [node(0, [1, 3]), node(1, [2]), node(2, []), node(3, [0, 4]), node(4, [3, 5]), node(5, [])];
    const bound = boundForExits(nodes, [2, 5]);
    const ends = (from: number, to: number) => bound.get(from * nodes.length + to);
    expect(ends(1, 2)).toEqual([2]);
    expect(ends(0, 1)).toEqual([2]);
    expect(ends(4, 5)).toEqual([5]);
    expect(ends(3, 4)).toEqual([5]);
    // From 3 there is the way back to 0 for a car that came from elsewhere, and 0 has two exits to choose from.
    expect(ends(3, 0)).toEqual([2]);
    expect(ends(0, 3)).toEqual([5]);
    expect(ends(4, 3)).toEqual([2]);
  });

  // Two dozen cars used to pile up at each of these within 100 seconds.
  for (const [id, x, z] of [['midtown', 582, -1788], ['midtown', -1642, 1788], ['chicago', 971, -1788]] as const) {
    test(`no queue builds up at the gate near ${x}, ${z} in ${id} while the player watches`, () => {
      const sim = new Simulation({ level: getLevel(id), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
      const { nodes } = sim.city.roadGraph;
      const gate = nodes.find((n) => n.trafficOut?.length === 0 && Math.hypot(n.x - x, n.z - z) < 2)!;
      const inner = nodes[gate.neighbors[0]];
      const len = Math.hypot(inner.x - gate.x, inner.z - gate.z);
      const [ux, uz] = [(inner.x - gate.x) / len, (inner.z - gate.z) / len];
      const [camX, camZ] = [gate.x + ux * 30 - uz * 9, gate.z + uz * 30 + ux * 9];
      sim.settleAtPose(camX, camZ, Math.atan2(ux, uz), undefined, false);
      sim.setBubbleView({ camX, camZ, fwdX: -ux, fwdZ: -uz, cosHalfFov: 0.6, fogRangeM: 420 }, 'noon', 1);
      sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
      let most = 0;
      for (let i = 0; i < 70 / DT; i++) {
        sim.step(DT);
        if (i % 60 !== 0) continue;
        const waiting = sim.ecs.query(TrafficBrainComponent, KinematicBodyComponent, ActiveComponent).filter((car) => {
          const { position, velocity } = sim.ecs.requireComponent(car, KinematicBodyComponent).body;
          return sim.ecs.requireComponent(car, ActiveComponent).active && Math.hypot(position.x - gate.x, position.z - gate.z) < 110 && Math.hypot(velocity.x, velocity.z) < 0.4;
        });
        most = Math.max(most, waiting.length);
      }
      expect(most).toBeLessThan(5);
    }, 30_000);
  }
});
