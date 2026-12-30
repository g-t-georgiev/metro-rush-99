import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { PoliceOrderEvent, PoliceRadioEvent, PoliceReportEvent } from '@metro/sim/ecs/events';
import { PoliceControlRoom } from '@metro/sim/ecs/police/policeControlRoom';
import { PoliceReportSystem } from '@metro/sim/ecs/police/policeReportSystem';
import { vec3 } from '@metro/sim/engine/math';
import type { AgentPhysicsBody, RaycastVehicle } from '@metro/sim/engine/physics';
import { PoliceRadioSystem } from '@metro/sim/ecs/police/policeRadioSystem';
import { PoliceState } from '@metro/sim/ecs/police/policeState';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { POLICE_TUNING } from '@metro/sim/game/content/policeTuning';
import { Simulation } from '@metro/sim/sim/Simulation';
import { CHASING } from './policeJobs';

const DT = 1 / 60;
const { radio: RADIO } = POLICE_TUNING;

function setup() {
  const world = new ECSWorld();
  const state = new PoliceState();
  state.step.player = { position: vec3.create() } as RaycastVehicle;
  const control = new PoliceControlRoom(state);
  world.addFixedSystem(new PoliceReportSystem(state, control)).addFixedSystem(new PoliceRadioSystem(state, control));
  const cop = world.createEntity();
  const body: AgentPhysicsBody = { position: vec3.create(), velocity: vec3.create(), mass: 1400, radius: 1.7, stunTimer: 0, headingRad: 0 };
  world.addComponent(cop, KinematicBodyComponent, new KinematicBodyComponent(body)).addComponent(cop, PoliceBrainComponent, new PoliceBrainComponent('', 1));
  /** One more car is called. */
  const send = (): void => {
    control.release(world, cop, 'lost');
    control.order(world, cop, 'chase', 'called');
  };
  const block = (): void => control.order(world, cop, 'block', 'block', vec3.create(50, 0, 0));
  /** What is said in `sec`. */
  const hear = (sec: number, each?: () => void): PoliceRadioEvent[] => {
    const said: PoliceRadioEvent[] = [];
    for (let i = 0; i < Math.round(sec / DT); i++) {
      each?.();
      world.stepFixed(DT, 0);
      for (const e of world.events.read(PoliceRadioEvent)) said.push(e);
    }
    return said;
  };
  /** What is called in that time. */
  const listen = (sec: number, each?: () => void): string[] => hear(sec, each).filter((e) => e.part === 'call').map((e) => e.kind);
  return { world, control, cop, body, state, hear, listen, send, block };
}

describe('what the police say over the radio', () => {
  test('a car that is sent, but not one line for each of many', () => {
    const { listen, send } = setup();
    expect(listen(RADIO.againSec - 1, send)).toEqual(['sent']);
    expect(listen(2, send)).toEqual(['sent']);
  });

  test('the same special car once in a while only, however often it is brought', () => {
    const { listen, control, world, cop } = setup();
    const bring = (): void => {
      control.release(world, cop, 'lost');
      control.order(world, cop, 'chase', 'special');
    };
    expect(listen(RADIO.sameCarSec - 1, bring)).toEqual(['special']);
    expect(listen(2, bring)).toEqual(['special']);
  });

  test('not that they lost the player right after they found them, unless it lasts', () => {
    const { state, listen, world, cop, control } = setup();
    state.step.cops = [cop];
    state.anyChasing = true;
    control.order(world, cop, 'chase', 'seen');
    world.requireComponent(cop, PoliceBrainComponent).seesPlayer = true;
    const lose = (sec: number) => Object.assign(state, { searching: true, hiddenSec: sec });
    lose(RADIO.lostSec + 1);
    expect(listen(1)).toEqual(['lost']);
    state.searching = false;
    expect(listen(1)).toEqual(['found']);
    lose(RADIO.lostSec + 1);
    expect(listen(RADIO.lostAgainSec - 2)).toEqual([]);
    expect(listen(3)).toEqual(['lost']);
  });

  test('a roadblock at once, whatever was said before', () => {
    const { listen, send, block } = setup();
    send();
    listen(0.1);
    send();
    block();
    expect(listen(0.1)).toEqual(['block']);
  });

  test('that they lost the player: once each time, and not for a moment behind a lorry', () => {
    const { state, listen } = setup();
    state.searching = true;
    state.hiddenSec = RADIO.lostSec / 2;
    expect(listen(1)).toEqual([]);
    state.hiddenSec = RADIO.lostSec + 1;
    expect(listen(10)).toEqual(['lost']);
    state.searching = false;
    listen(0.1);
    state.searching = true;
    expect(listen(1)).toEqual(['lost']);
  });

  test('in a real chase a car that is sent is told, from where it is', () => {
    const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.police.density = 1;
    const cops = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent);
    const said: PoliceRadioEvent[] = [];
    for (let i = 0; i < 40 / DT && said.length === 0; i++) {
      const { x, y, z } = sim.vehicle.position;
      const near = sim.ecs.requireComponent(cops[0], KinematicBodyComponent).body.position;
      // One stays on the player, who keeps moving on the spot: the others are called.
      if (i === 0) Object.assign(near, { x: x + 12, y, z });
      Object.assign(sim.ecs.requireComponent(cops[0], PoliceBrainComponent), { ...CHASING, heatTimer: 20 });
      sim.step(DT);
      said.push(...sim.ecs.events.read(PoliceRadioEvent).filter((e) => e.kind === 'sent'));
    }
    expect(said.length).toBeGreaterThan(0);
    const nearest = Math.min(...cops.map((id) => {
      const { x, z } = sim.ecs.requireComponent(id, KinematicBodyComponent).body.position;
      return Math.hypot(x - said[0].unit!.x, z - said[0].unit!.z);
    }));
    expect(nearest).toBeLessThan(3);
  }, 30_000);
});

describe('the answer', () => {
  const parts = (said: PoliceRadioEvent[]) => said.map((e) => `${e.kind} ${e.part}`);

  test('comes from the same car a moment later', () => {
    const { hear, send } = setup();
    send();
    const said = hear(RADIO.answerSec + 0.1);
    expect(parts(said)).toEqual(['sent call', 'sent answer']);
    expect(said[1].unit!.no).toBe(1);
    expect(hear(5)).toEqual([]);
  });

  test('tells where the car is by then, not where it was', () => {
    const { hear, send, body } = setup();
    send();
    hear(1);
    body.position.x = 40;
    body.velocity.x = 12;
    expect(hear(RADIO.answerSec)[0].unit).toMatchObject({ x: 40, vx: 12 });
  });

  test('never comes from a car that was taken off, given something else or wrecked', () => {
    const off: ((s: ReturnType<typeof setup>) => void)[] = [
      (s) => s.control.release(s.world, s.cop, 'lost'),
      (s) => s.control.order(s.world, s.cop, 'patrol', 'stand-down'),
      (s) => (s.world.requireComponent(s.cop, PoliceBrainComponent).wrecked = true),
      (s) => s.world.addComponent(s.cop, ActiveComponent, new ActiveComponent(false)),
    ];
    for (const change of off) {
      const s = setup();
      s.send();
      expect(parts(s.hear(1))).toEqual(['sent call']);
      change(s);
      expect(s.hear(5)).toEqual([]);
    }
  });

  test('is not waited for after a line that has none', () => {
    const { hear, control, world, cop } = setup();
    control.report(world, 'wrecked', vec3.create(), cop);
    expect(parts(hear(5))).toEqual(['wrecked call']);
  });

  test('gives way to a call that matters more', () => {
    const { hear, send, block } = setup();
    send();
    hear(1);
    block();
    expect(parts(hear(5))).toEqual(['block call', 'block answer']);
  });
});

test('never more lines in a minute than the police tuning allows, whatever happens', () => {
  const { hear, send, block } = setup();
  const at: number[] = [];
  for (let i = 0; i < 150 / 0.5; i++) {
    send();
    block();
    for (const _ of hear(0.5)) at.push(i * 0.5);
  }
  expect(at.length).toBeGreaterThan(RADIO.linesPerMin);
  for (const t of at) expect(at.filter((a) => a >= t && a < t + 59).length).toBeLessThanOrEqual(RADIO.linesPerMin);
});

test('every line of a real chase comes from an order or a report of just then', () => {
  const sim = new Simulation({ level: getLevel('chicago'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.police.density = 1;
  const cops = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent);
  const { x, y, z } = sim.vehicle.position;
  Object.assign(sim.ecs.requireComponent(cops[0], KinematicBodyComponent).body.position, { x: x + 12, y, z });
  let called: PoliceRadioEvent | null = null;
  /** The numbers of the cars that had news, and when. */
  const news = new Map<number, number>();
  let lines = 0;
  const begun: number[] = [];
  for (let i = 0; i < 60 / DT; i++) {
    Object.assign(sim.ecs.requireComponent(cops[0], PoliceBrainComponent), { ...CHASING, heatTimer: 20 });
    sim.step(DT);
    for (const e of sim.ecs.events.read(PoliceOrderEvent)) news.set(e.unit, i);
    for (const e of sim.ecs.events.read(PoliceReportEvent)) news.set(e.unit, i);
    for (const e of sim.ecs.events.read(PoliceRadioEvent)) {
      lines++;
      if (e.part === 'call') {
        if (e.kind === 'seen') begun.push(i);
        called = e;
        if (e.unit && e.kind !== 'seen' && e.kind !== 'lost' && e.kind !== 'found') expect(news.get(e.unit.no)).toBe(i);
      } else {
        expect(called?.kind).toBe(e.kind);
        expect(called?.unit?.no).toBe(e.unit?.no as number);
      }
    }
  }
  expect(lines).toBeGreaterThan(3);
  // Only the first car of the chase says that it is after the player.
  expect(begun).toHaveLength(1);
}, 60_000);
