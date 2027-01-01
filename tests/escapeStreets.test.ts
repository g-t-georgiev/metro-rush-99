import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { PoliceRadioEvent } from '@metro/sim/ecs/events';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { policeTuningFor } from '@metro/sim/game/content/policeTuning';
import { exitBehind, knownExit, learnExits, streetEnd, trustIn } from '@metro/sim/game/escapeStreets';
import { pickRoadblockSite } from '@metro/sim/game/policeTactics';
import { Simulation } from '@metro/sim/sim/Simulation';
import { CHASING } from './policeJobs';

const DT = 1 / 60;
const LEARN = policeTuningFor('hard').learn;

/** East to a crossing at (200, 0); its south arm bends once on the way to the next one, 200 m on. */
const NODES: CityRoadNode[] = [
  { id: 0, x: 0, z: 0, neighbors: [1] },
  { id: 1, x: 200, z: 0, neighbors: [0, 2, 3, 6] },
  { id: 2, x: 500, z: 0, neighbors: [1] },
  { id: 3, x: 200, z: 60, neighbors: [1, 4] },
  { id: 4, x: 210, z: 200, neighbors: [3, 5, 7] },
  { id: 5, x: 210, z: 400, neighbors: [4] },
  { id: 6, x: 200, z: -300, neighbors: [1] },
  { id: 7, x: 400, z: 200, neighbors: [4] },
];

describe('the streets by which the player gets away', () => {
  test('a way out of a junction is the same one all along the street', () => {
    expect(exitBehind(NODES, 1, 3)).toEqual({ at: 1, to: 3 });
    expect(exitBehind(NODES, 3, 4)).toEqual({ at: 1, to: 3 });
    expect(exitBehind(NODES, 0, 1)).toBeNull();
    expect(streetEnd(NODES, 1, 3)).toBe(4);
    expect(streetEnd(NODES, 1, 2)).toBe(2);
  });

  test('one used again counts for more, older ones for less, and there is an end to it', () => {
    const south = { at: 1, to: 3, sec: 0 };
    const once = learnExits([], [south, south], LEARN);
    expect(once).toEqual([{ at: 1, to: 3, times: 1 }]);
    const twice = learnExits(once, [south], LEARN);
    expect(twice[0].times).toBeCloseTo(1 + LEARN.fade);
    expect(once[0].times).toBe(1);
    expect(trustIn(twice[0], LEARN)).toBeGreaterThan(trustIn(once[0], LEARN));
    expect(trustIn({ at: 0, to: 0, times: 50 }, LEARN)).toBe(1);
    let known = once;
    for (let i = 0; i < 10; i++) known = learnExits(known, [{ at: 4, to: 5, sec: 0 }], LEARN);
    expect(known.map((e) => e.to)).toEqual([5]);
    const many = Array.from({ length: 200 }, (_, at) => ({ at, to: at + 1, sec: 0 }));
    expect(learnExits([], many, LEARN).length).toBe(LEARN.streets);
  });

  test('the roadblock stands round the corner, and not where they do not turn', () => {
    const { roadblock } = policeTuningFor('hard');
    const known = [{ at: 1, to: 3, times: 2 }];
    const turn = (from: CityRoadNode, at: CityRoadNode) => {
      const exit = knownExit(NODES, known, from.id, at.id);
      return exit && NODES[exit.to];
    };
    const site = pickRoadblockSite({ nodes: NODES }, { x: 110, z: 0 }, 25, 0, roadblock, { turnAt: turn, fits: () => true })!;
    expect(site.z).toBeGreaterThanOrEqual(18);
    expect(site.dirZ).toBeGreaterThan(0.9);
    // Straight on without that knowledge, and nowhere if they come from another side and go no known way.
    expect(pickRoadblockSite({ nodes: NODES }, { x: 110, z: 0 }, 25, 0, roadblock)!.z).toBe(0);
    expect(pickRoadblockSite({ nodes: NODES }, { x: 110, z: 0 }, 25, 0, roadblock, { turnAt: () => null, fits: () => true })).toBeNull();
    // Where it would be seen it stands further on, or nowhere.
    const further = { ...roadblock, maxAheadM: 500 };
    const on = pickRoadblockSite({ nodes: NODES }, { x: 110, z: 0 }, 25, 0, further, { turnAt: turn, fits: (s) => s.z > 150 })!;
    expect(on.z).toBeGreaterThan(150);
    expect(pickRoadblockSite({ nodes: NODES }, { x: 110, z: 0 }, 25, 0, further, { turnAt: turn, fits: () => false })).toBeNull();
    // Coming up that very street there is no way back into it.
    expect(knownExit(NODES, known, 3, 1)).toBeNull();
  });
});

/** Moves the player's car along the streets of Midtown with cops kept on the chase, or all of them out of sight. */
function drive(tier: 'normal' | 'hard') {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.setDifficulty(tier);
  sim.traffic.density = 0;
  sim.roamers.enabled = false;
  const { ecs, vehicle, police } = sim;
  const { nodes } = sim.city.roadGraph;
  const cops = ecs.query(PoliceBrainComponent, KinematicBodyComponent);
  const flat = (i: number) => Math.abs(nodes[i].y ?? 0) < 0.1;
  const far = (a: number, b: number) => Math.hypot(nodes[a].x - nodes[b].x, nodes[a].z - nodes[b].z);
  /** Along a street, over a junction and round its corner, on the ground. */
  const route = (() => {
    for (const J of nodes) {
      if (J.neighbors.length !== 4 || !flat(J.id)) continue;
      for (const a of J.neighbors) {
        if (!flat(a) || far(a, J.id) < 110 || nodes[a].neighbors.length < 3) continue;
        for (const b of J.neighbors) {
          if (b === a || !flat(b) || far(b, J.id) < 110 || nodes[b].neighbors.length < 3) continue;
          const dot = ((J.x - nodes[a].x) * (nodes[b].x - J.x) + (J.z - nodes[a].z) * (nodes[b].z - J.z)) / (far(a, J.id) * far(b, J.id));
          if (Math.abs(dot) < 0.05) return [a, J.id, b];
        }
      }
    }
    throw new Error('no such corner');
  })();
  const said: string[] = [];
  const go = (sec: number, seen: boolean, startM: number, speedMs = 14, until: () => boolean = () => false) => {
    const [a, j, b] = route;
    const first = far(a, j);
    for (let i = 0; i < sec / DT && !until(); i++) {
      const m = Math.min(startM + i * DT * speedMs, first + far(j, b) - 1);
      const [from, to, along] = m < first ? [a, j, m] : [j, b, m - first];
      const [dx, dz] = [(nodes[to].x - nodes[from].x) / far(from, to), (nodes[to].z - nodes[from].z) / far(from, to)];
      vehicle.reset(nodes[from].x + dx * along, 0.6, nodes[from].z + dz * along, Math.atan2(-dx, -dz));
      vehicle.velocity.x = dx * speedMs;
      vehicle.velocity.z = dz * speedMs;
      cops.forEach((id, k) => {
        const { body } = ecs.requireComponent(id, KinematicBodyComponent);
        const brain = ecs.requireComponent(id, PoliceBrainComponent);
        // With the player, or far off where nobody sees anything.
        if (seen && k === 0) {
          Object.assign(body.position, { x: vehicle.position.x - dx * 9, y: 0.65, z: vehicle.position.z - dz * 9 });
          Object.assign(brain, CHASING);
          brain.heatTimer = 60;
        } else if (!seen) Object.assign(body.position, { x: vehicle.position.x + 900 + k * 9, y: 0.65, z: vehicle.position.z + 900 });
      });
      sim.step(DT);
      for (const e of ecs.events.read(PoliceRadioEvent)) if (e.part === 'call') said.push(e.kind);
    }
  };
  return { sim, police, cops, route, go, said, first: far(route[0], route[1]) };
}

describe('police who learn', () => {
  test('on hard they remember the corner by which the player got away; on normal nothing', () => {
    for (const tier of ['hard', 'normal'] as const) {
      const c = drive(tier);
      // Seen up to the corner, then gone round it.
      c.go(4, true, c.first - 40);
      expect(c.police.anyChasing).toBe(true);
      expect(c.police.state.exits).toEqual([]);
      c.go(60, false, c.first + 16, 5, () => !c.police.anyChasing);
      expect(c.police.anyChasing).toBe(false);
      const [, at, to] = c.route;
      if (tier === 'hard') expect(c.police.state.exits.some((e) => e.at === at && e.to === to)).toBe(true);
      else expect(c.police.state.exits).toEqual([]);
    }
  }, 60_000);

  test('a chase that ends some other way teaches them nothing', () => {
    const c = drive('hard');
    c.go(5, true, c.first - 40);
    c.police.standDown(30);
    c.go(1, false, c.first + 30);
    expect(c.police.anyChasing).toBe(false);
    expect(c.police.state.exits).toEqual([]);
  }, 60_000);

  test('next time a roadblock stands round that corner, and a rewind takes back what they learned', () => {
    const c = drive('hard');
    const { state } = c.police;
    const [, at, to] = c.route;
    state.exits = [{ at, to, times: 50 }];
    state.chaseAgeSec = 40;
    state.roadblockRestSec = 0;
    for (const id of c.cops.slice(1)) {
      const { body } = c.sim.ecs.requireComponent(id, KinematicBodyComponent);
      body.position.x += 5000;
      c.sim.ecs.requireComponent(id, ActiveComponent).active = true;
    }
    c.go(6, true, c.first - 90, 14, () => state.roadblock !== null);
    expect(state.roadblock).not.toBeNull();
    const { nodes } = c.sim.city.roadGraph;
    const { site, expectedFromM } = state.roadblock!;
    const len = Math.hypot(nodes[to].x - nodes[at].x, nodes[to].z - nodes[at].z);
    expect((site.dirX * (nodes[to].x - nodes[at].x) + site.dirZ * (nodes[to].z - nodes[at].z)) / len).toBeGreaterThan(0.95);
    expect(expectedFromM).toBeGreaterThan(20);
    expect(c.said).toContain('block-known');

    c.go(1, true, c.first - 60);
    const before = state.exits;
    c.go(1, true, c.first - 46);
    state.exits = [];
    c.go(0.5, true, c.first - 32);
    expect(c.sim.beginRewind()).toBe(true);
    for (let i = 0; i < 1.2 / DT; i++) c.sim.stepRewind(DT, 1);
    c.sim.resumeRewind();
    expect(state.exits).toBe(before);
  }, 60_000);
});
