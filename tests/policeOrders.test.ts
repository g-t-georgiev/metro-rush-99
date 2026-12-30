import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { PoliceOrderEvent, PoliceReportEvent } from '@metro/sim/ecs/events';
import type { PoliceOrder } from '@metro/sim/game/policeOrders';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { Simulation } from '@metro/sim/sim/Simulation';
import { CHASING } from './policeJobs';

const DT = 1 / 60;

function simOf() {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  const cops = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent);
  const brain = (id: number) => sim.ecs.requireComponent(id, PoliceBrainComponent);
  return { sim, cops, brain, control: sim.police.control };
}

describe('orders of the control room', () => {
  test('only the control room gives one, and a rewind puts one back', () => {
    const root = join(import.meta.dir, '..');
    const writers = ['packages/sim/src', 'src', 'apps/server/src'].flatMap((dir) =>
      readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
        .filter((f) => /\.tsx?$/.test(f) && /\b(brain|cop|p)\.order = /.test(readFileSync(join(root, dir, f), 'utf8')))
        .map((f) => f.replaceAll('\\', '/').split('/').pop()));
    expect(writers.sort()).toEqual(['policeControlRoom.ts', 'rewindMemory.ts']);
  });

  test('taken from the chase for a roadblock, a car goes on with it after; one from patrol goes back there', () => {
    const { sim, cops: [a, b, c], brain, control } = simOf();
    for (const id of [a, c]) control.order(sim.ecs, id, 'chase', 'seen');
    for (const id of [a, b, c]) control.order(sim.ecs, id, 'block', 'block', { x: 10, y: 0, z: 20 });
    expect([a, b, c].map((id) => [brain(id).roadblock, brain(id).chasing])).toEqual([[true, true], [true, false], [true, true]]);
    // Given up while it stood there.
    control.endChase(sim.ecs, c, 'lost');
    expect([brain(c).roadblock, brain(c).chasing]).toEqual([true, false]);
    for (const id of [a, b, c]) control.liftBlock(sim.ecs, id);
    expect([a, b, c].map((id) => brain(id).order.job)).toEqual(['chase', 'patrol', 'patrol']);
    control.release(sim.ecs, a, 'event');
    expect(brain(a).chasing).toBe(false);
  });

  test('each one is told once: which unit, from what to what, why and where', () => {
    const { sim, cops: [a, b], brain, control } = simOf();
    control.order(sim.ecs, b, 'chase', 'called');
    control.order(sim.ecs, b, 'chase', 'seen');
    control.release(sim.ecs, a, 'event');
    const told = sim.ecs.events.read(PoliceOrderEvent);
    expect(told.length).toBe(1);
    const { position } = sim.ecs.requireComponent(b, KinematicBodyComponent).body;
    expect(told[0]).toMatchObject({ entity: b, unit: brain(b).unit, from: 'patrol', job: 'chase', why: 'called', to: null, at: { x: position.x, z: position.z } });
    expect(sim.city.roadGraph.nodes[told[0].at.node]).toBeDefined();
    // Sent on to another place it is news again.
    control.order(sim.ecs, a, 'search', 'tip', { x: 0, y: 0, z: 0 });
    control.order(sim.ecs, a, 'search', 'tip', { x: 90, y: 0, z: 0 });
    expect(sim.ecs.events.read(PoliceOrderEvent).slice(1).map((e) => e.to?.x)).toEqual([0, 90]);
  });

  test('every unit has a number of its own', () => {
    const { cops, brain } = simOf();
    expect(new Set(cops.map((id) => brain(id).unit)).size).toBe(cops.length);
    expect(Math.min(...cops.map((id) => brain(id).unit))).toBe(1);
  });
});

describe('a chase', () => {
  /** Drives on for `sec` and gives back every step's orders, and where all cops were. */
  const drive = (game: ReturnType<typeof simOf>, sec: number, orders = new Map<number, PoliceOrder[]>()) => {
    const { sim, cops, brain } = game;
    const seen: string[] = [];
    for (let i = 0; i < sec * 60; i++) {
      sim.setPlayerInput({ throttle: 0.7, brake: 0, steer: Math.sin(i / 90) * 0.3, handbrake: false });
      sim.step(DT);
      orders.set(sim.elapsedTime, cops.map((id) => brain(id).order));
      if (i % 20 > 0) continue;
      seen.push(cops.map((id) => {
        const { position: p, headingRad } = sim.ecs.requireComponent(id, KinematicBodyComponent).body;
        return [p.x, p.z, headingRad, brain(id).order.job, sim.ecs.requireComponent(id, ActiveComponent).active].join();
      }).join(';'));
    }
    return seen;
  };
  const begin = () => {
    const game = simOf();
    const { sim, cops, brain } = game;
    const { x, y, z } = sim.vehicle.position;
    Object.assign(sim.ecs.requireComponent(cops[0], KinematicBodyComponent).body.position, { x: x + 9, y, z: z + 9 });
    Object.assign(brain(cops[0]), { ...CHASING, heatTimer: 20 });
    return game;
  };

  test('goes the same way every time', () => {
    const run = () => {
      const game = begin();
      const told: string[] = [];
      const seen = [0, 1, 2].flatMap(() => {
        const part = drive(game, 8);
        told.push(...[...game.sim.ecs.events.read(PoliceOrderEvent)].map((e) => `${e.unit} ${e.job} ${e.why}`), ...game.sim.ecs.events.read(PoliceReportEvent).map((e) => e.kind));
        return part;
      });
      return { seen, told };
    };
    const first = run();
    expect(run()).toEqual(first);
  }, 30_000);

  test('a rewind gives every unit the orders it had then', () => {
    const game = begin();
    const { sim, cops, brain } = game;
    const orders = new Map<number, PoliceOrder[]>();
    drive(game, 3, orders);
    const before = cops.map((id) => brain(id).order);
    for (const id of cops) sim.police.control.order(sim.ecs, id, brain(id).chasing ? 'patrol' : 'chase', 'event');
    drive(game, 2, orders);
    expect(cops.map((id) => brain(id).order)).not.toEqual(before);
    expect(sim.beginRewind()).toBe(true);
    while (sim.elapsedTime > 2.8) if (!sim.stepRewind(DT, 1)) break;
    sim.resumeRewind();
    const now = cops.map((id) => brain(id).order);
    // Kept a few times a second: they are those of some step just before.
    const then = [...orders].filter(([t]) => t <= sim.elapsedTime + DT && t > sim.elapsedTime - 0.3).map(([, o]) => o);
    expect(then.some((o) => o.every((x, i) => x === now[i]))).toBe(true);
  }, 30_000);
});
