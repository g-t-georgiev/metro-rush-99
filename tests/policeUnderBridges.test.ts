import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { distanceToEdge, edgeHeightAt } from '@metro/sim/game/roadNetwork';
import { nearestRoadNode, planRoadRoute, type RoutePoint } from '@metro/sim/game/roadRoute';
import { Simulation } from '@metro/sim/sim/Simulation';
import { CHASING } from './policeJobs';

interface Spot {
  x: number;
  y: number;
  z: number;
}
const RIDE_M = 0.65;
const away = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);

/** A quiet city and the middles of its roads, on the street and raised, with those on the street beside or under a raised one. */
function open(id: string) {
  const sim = new Simulation({ level: getLevel(id), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.traffic.density = 0;
  sim.roamers.enabled = false;
  const { nodes, edges = [] } = sim.city.roadGraph;
  const middles = (ok: (y: number) => boolean): Spot[] =>
    edges
      .filter((e) => ok(nodes[e.a].y ?? 0) && ok(nodes[e.b].y ?? 0) && away(nodes[e.a], nodes[e.b]) > 25)
      .map((e) => ({ x: (nodes[e.a].x + nodes[e.b].x) / 2, y: ((nodes[e.a].y ?? 0) + (nodes[e.b].y ?? 0)) / 2, z: (nodes[e.a].z + nodes[e.b].z) / 2 }));
  const street = middles((y) => y < 0.2);
  const raised = middles((y) => y > 3.5);
  const below = street.filter((p) => (nodes[nearestRoadNode(sim.city.roadGraph, p.x, p.z)].y ?? 0) > 3);
  return { sim, street, raised, below };
}

/** Some pairs of player and cop, 60 to 130 m apart. */
function pairs(players: readonly Spot[], cops: readonly Spot[], most: number): Array<[Spot, Spot]> {
  const out: Array<[Spot, Spot]> = [];
  const step = Math.max(1, Math.floor(players.length / most));
  for (let i = 0; i < players.length; i += step) {
    const near = cops.filter((c) => away(c, players[i]) > 60 && away(c, players[i]) < 130);
    if (near.length > 0) out.push([players[i], near[(i * 7) % near.length]]);
  }
  return out;
}

describe('cops and raised roads', () => {
  for (const id of ['midtown', 'chicago']) {
    const { sim, street, raised, below } = open(id);
    const graph = sim.city.roadGraph;
    const { nodes, edges = [] } = graph;

    test(`${id}: the way to a player beside or under a raised road ends on the street, and up to one on it`, () => {
      const plan = (p: Spot, c: Spot): RoutePoint[] => planRoadRoute(graph, c.x, c.z, p.x, p.z, 1, { from: c.y, to: p.y });
      const cases = [...pairs(below, street, 100), ...pairs(below, raised, 100), ...pairs(raised, street, 100)];
      expect(cases.length).toBeGreaterThan(120);
      const wrong = cases.filter(([p, c]) => {
        const last = plan(p, c).at(-2);
        // With no junction between, they are on one road.
        if (!last) return Math.abs(p.y - c.y) > 2.5;
        if (Math.abs(last.y! - p.y) <= 2.5) return false;
        // That far up or down only as an end of the very ramp the player is on.
        return !edges.some((e) => [e.a, e.b].some((n) => away(nodes[n], last) < 0.1 && Math.abs((nodes[n].y ?? 0) - last.y!) < 0.1) && distanceToEdge(nodes, e, p.x, p.z) < 0.5 && Math.abs(edgeHeightAt(nodes, e, p.x, p.z) - p.y) < 0.5);
      });
      expect(wrong.map(([p]) => `${Math.round(p.x)}, ${Math.round(p.z)}`)).toEqual([]);
    }, 20_000);

    test(`${id}: a cop on the street gets to a player there without going up`, () => {
      const cops = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent);
      const brain = sim.ecs.requireComponent(cops[0], PoliceBrainComponent);
      const kin = sim.ecs.requireComponent(cops[0], KinematicBodyComponent);
      let there = 0;
      let tried = 0;
      // Where the way by road is short, so that it takes no more than half a minute.
      for (const [p, c] of pairs(below, street, 60)) {
        if (tried === 6) break;
        const way = planRoadRoute(graph, c.x, c.z, p.x, p.z, 1, { from: 0, to: 0 });
        if (way.some((w) => w.y! > 0.2) || way.reduce((sum, w, i) => sum + away(w, i ? way[i - 1] : c), 0) > 250) continue;
        tried++;
        Object.assign(brain, { ...CHASING, wrecked: false, holding: false, replanSec: 0, sightCheckSec: 0, straightCheckSec: 0 });
        brain.route.length = 0;
        kin.vehicle?.repairAll();
        Object.assign(kin.body.position, { x: c.x, y: RIDE_M, z: c.z });
        Object.assign(kin.body.velocity, { x: 0, y: 0, z: 0 });
        for (let t = 0; t < 60 * 30; t++) {
          sim.vehicle.reset(p.x, RIDE_M, p.z, 0);
          sim.police.roadblock = null;
          Object.assign(brain, { ...CHASING, heatTimer: 60, seesPlayer: true, lookSec: 1 });
          cops.forEach((cop, k) => (sim.ecs.requireComponent(cop, ActiveComponent).active = k === 0));
          sim.step(1 / 60);
          if (away(kin.body.position, p) < 14 && kin.body.position.y < 2) {
            there++;
            break;
          }
        }
      }
      expect(tried).toBeGreaterThanOrEqual(4);
      expect(there).toBeGreaterThanOrEqual(tried - 1);
    }, 40_000);
  }
});

describe('a player in the gap beside the West 23rd Street ramp', () => {
  // 5 m wide, between a building and the ramp, which is over 3 m up there.
  const gap: Spot = { x: -1735.5, y: 0, z: 1702 };
  const { sim } = open('midtown');
  const graph = sim.city.roadGraph;
  const { nodes, edges = [] } = graph;
  const ramp = edges.filter((e) => Math.abs(edgeHeightAt(nodes, e, gap.x, gap.z) - 3.3) < 1 && distanceToEdge(nodes, e, gap.x, gap.z) < e.halfWidth + 6).sort((a, b) => distanceToEdge(nodes, a, gap.x, gap.z) - distanceToEdge(nodes, b, gap.x, gap.z))[0];
  const from = nodes.filter((n) => (n.y ?? 0) < 0.1 && n.neighbors.length > 2 && away(n, gap) > 60 && away(n, gap) < 260);
  const way = (c: { x: number; z: number }, p: Spot): RoutePoint[] => planRoadRoute(graph, c.x, c.z, p.x, p.z, 1, { from: 0, to: p.y, toTheirLevel: true });

  test('the police come along the street, not up the ramp', () => {
    expect(ramp).toBeDefined();
    expect(from.length).toBeGreaterThan(5);
    const ends = from.map((c) => way(c, gap).at(-2)?.y ?? 0);
    expect(Math.max(...ends)).toBeLessThanOrEqual(2);
    expect(nodes[nearestRoadNode(graph, gap.x, gap.z, 0)].y ?? 0).toBeLessThanOrEqual(2);
  });

  test('and up the ramp for a player on it', () => {
    const [a, b] = [nodes[ramp.a], nodes[ramp.b]];
    const on = { x: (a.x + b.x) / 2, y: ((a.y ?? 0) + (b.y ?? 0)) / 2, z: (a.z + b.z) / 2 };
    for (const c of from) {
      const last = way(c, on).at(-2)!;
      expect([a, b].some((n) => away(n, last) < 0.1)).toBe(true);
    }
  });
});
