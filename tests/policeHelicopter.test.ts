import { describe, expect, test } from 'bun:test';
import { ActiveComponent, HelicopterComponent, KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { PoliceRadioEvent } from '@metro/sim/ecs/events';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { POLICE_TUNING, policeTuningFor } from '@metro/sim/game/content/policeTuning';
import { raycastWorld } from '@metro/sim/engine/physics';
import { flyTowards, noteTrail, trailPoint } from '@metro/sim/game/helicopterFlight';
import { noteHelicopter, ReplayHelicopterKey, showHelicopterAt } from '@metro/sim/sim/replayHelicopter';
import { Simulation } from '@metro/sim/sim/Simulation';
import { heatLevels } from '@metro/content';
import { collectWorldSounds } from '../src/game/worldSounds';
import { CHASING } from './policeJobs';

const DT = 1 / 60;
const N = POLICE_TUNING.helicopter;

/** A chase in Midtown with one cop held beside the player, who stands at (x, z). */
function chase(tier: 'easy' | 'normal' | 'hard' = 'normal') {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.setDifficulty(tier);
  const { ecs, vehicle, police } = sim;
  const cops = ecs.query(PoliceBrainComponent, KinematicBodyComponent);
  const id = ecs.query(HelicopterComponent)[0];
  const h = ecs.requireComponent(id, HelicopterComponent);
  const said: string[] = [];
  const opts = { copSees: true, heat: 4, on: true, stand: null as { x: number; z: number } | null };
  const step = (sec: number, until: () => boolean = () => false) => {
    for (let i = 0; i < sec / DT && !until(); i++) {
      // Nobody shoves the player from here.
      if (opts.stand) vehicle.reset(opts.stand.x, vehicle.position.y, opts.stand.z, 0);
      if (opts.on) {
        const cop = ecs.requireComponent(cops[0], PoliceBrainComponent);
        const { position: p } = ecs.requireComponent(cops[0], KinematicBodyComponent).body;
        // Far off it knows nothing itself, but it is still on the chase.
        Object.assign(p, { x: vehicle.position.x + (opts.copSees ? 6 : POLICE_TUNING.sight.rangeM + 30), z: vehicle.position.z + 6 });
        Object.assign(cop, CHASING);
        cop.heatTimer = 30;
        // Nor does any other cop come by meanwhile.
        if (!opts.copSees) for (const other of cops.slice(1)) Object.assign(ecs.requireComponent(other, KinematicBodyComponent).body.position, { x: vehicle.position.x + 600, z: vehicle.position.z });
        police.state.chaseAgeSec = opts.heat >= 4 ? police.tuning.heat.afterSec[2] + 5 : police.tuning.heat.afterSec[1] + 1;
      }
      sim.step(DT);
      for (const e of ecs.events.read(PoliceRadioEvent)) if (e.part === 'call') said.push(e.kind);
    }
  };
  const active = () => ecs.requireComponent(id, ActiveComponent).active;
  return { sim, h, id, said, step, active, opts };
}

function rewind(sim: Simulation, sec: number): void {
  expect(sim.beginRewind()).toBe(true);
  for (let i = 0; i < sec / DT; i++) sim.stepRewind(DT, 1);
  sim.resumeRewind();
}

/** A place on the ground in Midtown with a raised road well over it. */
function underARoad(sim: Simulation): { x: number; z: number } {
  const { nodes, edges } = sim.city.roadGraph;
  for (const e of edges ?? []) {
    const [a, b] = [nodes[e.a], nodes[e.b]];
    const [x, z] = [(a.x + b.x) / 2, (a.z + b.z) / 2];
    if (Math.min(a.y ?? 0, b.y ?? 0) < 6 || sim.city.groundHeightAt(x, z, 0.5) > 0.1) continue;
    if (sim.city.spatialGrid.queryRadius(x, z, 5, []).every((c) => c.kind !== 'box' || c.min.y > 3)) return { x, z };
  }
  throw new Error('no such place');
}

describe('the police helicopter', () => {
  test('comes only at the top heat, out of the distance, and says so', () => {
    for (const tier of ['easy', 'normal', 'hard'] as const) {
      const t = policeTuningFor(tier);
      expect(heatLevels(t)).toBe(4);
      expect(t.helicopter.minHeat).toBe(4);
    }
    const c = chase();
    c.opts.heat = 3;
    c.step(3);
    expect(c.sim.police.heatLevel).toBe(3);
    expect(c.active()).toBe(false);
    c.opts.heat = 4;
    c.step(5, c.active);
    expect(c.active()).toBe(true);
    const { x, z } = c.sim.vehicle.position;
    expect(Math.hypot(c.h.x - x, c.h.z - z)).toBeGreaterThan(330);
    c.step(20, () => c.h.phase === 'over');
    expect(c.h.phase).toBe('over');
    expect(c.said).toContain('air');
    expect(collectWorldSounds(c.sim.ecs, x, 1, z, 1).some((s) => s.sound === 'rotor.police')).toBe(true);
    // One that has stayed long enough goes home, and is gone out of sight.
    c.step(N.staySec + 1, () => c.h.phase === 'leaving');
    c.step(15, () => !c.active());
    expect(c.active()).toBe(false);
    const now = c.sim.vehicle.position;
    expect(Math.hypot(c.h.x - now.x, c.h.z - now.z)).toBeGreaterThan(330);
    expect(c.said).toContain('air-home');
    expect(c.h.restSec).toBeGreaterThan(N.restSec - 1);
  }, 60_000);

  test('sees a player no cop sees, and loses them under a raised road', () => {
    const c = chase();
    c.step(25, () => c.h.phase === 'over' && c.h.y < 45);
    expect(c.h.phase).toBe('over');
    c.opts.copSees = false;
    c.step(2);
    expect(c.h.sees).toBe(true);
    expect(c.sim.police.searching).toBe(false);
    // What it sees, every cop on the chase knows.
    const chasing = c.sim.ecs.query(PoliceBrainComponent).map((id) => c.sim.ecs.requireComponent(id, PoliceBrainComponent)).filter((b) => b.chasing);
    expect(chasing.length).toBeGreaterThan(0);
    for (const b of chasing) {
      expect(b.seesPlayer).toBe(false);
      expect(b.searchLeg).toBe(0);
    }

    // Under the road, as if driven there: no jump, or it would be sent away.
    const at = underARoad(c.sim);
    c.opts.stand = at;
    Object.assign(c.h, { x: at.x, z: at.z + 20, y: 40, playerX: at.x, playerZ: at.z });
    c.step(0.5);
    expect(c.h.phase).toBe('over');
    expect(c.h.sees).toBe(false);
    c.step(N.loseSec + 1, () => c.h.phase === 'searching');
    expect(c.h.phase).toBe('searching');
    expect(c.said).toContain('air-lost');
    expect(c.sim.police.searching).toBe(true);
    c.step(N.searchSec + 1, () => c.h.phase === 'leaving');
    expect(c.h.phase).toBe('leaving');
  }, 60_000);

  test('never flies into a building behind a player who turns at every junction', () => {
    const c = chase();
    const { city, vehicle } = c.sim;
    const { nodes } = city.roadGraph;
    // Down in the streets: the ground roads, always the sharpest way on that is no way back.
    const near = (n: (typeof nodes)[number]) => Math.hypot(n.x - vehicle.position.x, n.z - vehicle.position.z);
    const ways = (i: number) => nodes[i].neighbors.filter((k) => Math.abs(nodes[k].y ?? 0) < 0.5);
    let from = nodes.reduce((best, n, i) => (Math.abs(n.y ?? 0) < 0.5 && ways(i).length > 2 && near(n) < near(nodes[best]) ? i : best), 0);
    let to = ways(from)[0];
    let gone = 0;
    let inside = 0;
    let flown = 0;
    const seen = new Map<number, number>();
    for (let i = 0; i < 75 / DT; i++) {
      const [a, b] = [nodes[from], nodes[to]];
      const long = Math.hypot(b.x - a.x, b.z - a.z);
      const [dx, dz] = [(b.x - a.x) / long, (b.z - a.z) / long];
      gone += 24 * DT;
      vehicle.reset(a.x + dx * Math.min(gone, long), 0.6, a.z + dz * Math.min(gone, long), Math.atan2(-dx, -dz));
      vehicle.velocity.x = dx * 24;
      vehicle.velocity.z = dz * 24;
      if (gone >= long) {
        const on = ways(to).filter((k) => k !== from);
        // Not round the same block for good.
        const turn = (k: number) => ((nodes[k].x - b.x) * dx + (nodes[k].z - b.z) * dz) / Math.hypot(nodes[k].x - b.x, nodes[k].z - b.z) + (seen.get(k) ?? 0);
        const next = on.length > 0 ? on.reduce((m, k) => (turn(k) < turn(m) ? k : m)) : from;
        seen.set(next, (seen.get(next) ?? 0) + 1);
        [from, to, gone] = [to, next, 0];
      }
      c.step(DT);
      if (!c.active() || c.h.phase !== 'over') continue;
      flown++;
      const { x, y, z } = c.h;
      const roof = raycastWorld({ x, y: 600, z }, { x: 0, y: -1, z: 0 }, 600, city.spatialGrid.queryRadius(x, z, 1, []));
      if ((roof?.point.y ?? 0) > y) inside++;
    }
    expect(flown * DT).toBeGreaterThan(30);
    expect(inside).toBe(0);
  }, 60_000);

  test('goes when the chase is over, and at once for a time trial', () => {
    const c = chase();
    c.step(20, () => c.h.phase === 'over');
    c.sim.police.standDown(60);
    c.opts.on = false;
    c.step(1);
    expect(c.h.phase).toBe('leaving');
    c.sim.police.callOffHelicopter(c.sim.ecs);
    expect(c.active()).toBe(false);
  }, 60_000);

  test('time under cover to shake it off grows with the difficulty', () => {
    const [easy, normal, hard] = (['easy', 'normal', 'hard'] as const).map((t) => policeTuningFor(t).helicopter);
    for (const key of ['loseSec', 'searchSec', 'spotM', 'staySec'] as const) {
      expect(easy[key]).toBeLessThan(normal[key]);
      expect(normal[key]).toBeLessThan(hard[key]);
    }
    expect(hard.restSec).toBeLessThan(easy.restSec);
  });

  test('a rewind takes it back to where it was, or away again', () => {
    const c = chase();
    c.step(20, () => c.h.phase === 'over');
    const { x, y, z, overSec } = c.h;
    const age = c.sim.police.state.chaseAgeSec;
    c.step(3);
    c.opts.on = false;
    rewind(c.sim, 3);
    expect(Math.hypot(c.h.x - x, c.h.y - y, c.h.z - z)).toBeLessThan(12);
    expect(Math.abs(c.h.overSec - overSec)).toBeLessThan(0.5);
    expect(c.sim.police.heatLevel).toBe(4);
    expect(c.sim.police.state.chaseAgeSec).toBeCloseTo(age, 0);
    rewind(c.sim, 12);
    expect(c.h.phase).toBe('away');
    expect(c.active()).toBe(false);
  }, 60_000);
});

describe('how it flies', () => {
  test('its place is back along the streets the player took, not across the corner', () => {
    const h = new HelicopterComponent();
    const p = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < 40; i++) {
      if (i < 25) p.z -= 2;
      else p.x += 2;
      h.clockSec += 0.1;
      noteTrail(h, p);
    }
    const at = trailPoint(h, p, 50);
    expect(at.x).toBeCloseTo(0, 0);
    expect(at.z).toBeCloseTo(-30, 0);
    // After a rewind its clock runs from earlier on: what came later is forgotten.
    h.clockSec = 2;
    noteTrail(h, { x: 0, y: 0, z: -40 });
    expect(h.trail.every((t) => t.t <= 2 && t.x === 0)).toBe(true);
  });

  test('never faster or harder than its numbers', () => {
    const h = new HelicopterComponent();
    let was = 0;
    for (let i = 0; i < 600; i++) {
      flyTowards(h, 5000, 100, 0, 0, 0, N, DT);
      const speed = Math.hypot(h.vx, h.vz);
      expect(speed).toBeLessThanOrEqual(N.speedMs + 1e-6);
      expect(speed - was).toBeLessThanOrEqual(N.accelMs2 * DT + 1e-6);
      was = speed;
    }
    expect(was).toBeGreaterThan(N.speedMs * 0.95);
  });

  test('a replay shows it where it was, and only while it was there', () => {
    const keys: ReplayHelicopterKey[] = [];
    const h = new HelicopterComponent();
    for (let i = 0; i <= 300; i++) {
      const t = i / 20;
      h.phase = t < 5 || t >= 10 ? 'away' : t < 7 ? 'coming' : 'over';
      h.x = t * 10;
      noteHelicopter(keys, t, h);
    }
    const shown = new HelicopterComponent();
    showHelicopterAt(keys, 4, shown);
    expect(shown.phase).toBe('away');
    showHelicopterAt(keys, 8.03, shown);
    expect(shown.phase).toBe('over');
    expect(shown.x).toBeCloseTo(80.3, 1);
    showHelicopterAt(keys, 12, shown);
    expect(shown.phase).toBe('away');
    expect(keys.length).toBeLessThan(60);
  });
});
