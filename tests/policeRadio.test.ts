import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { PoliceRadioEvent } from '@metro/sim/ecs/events';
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
import { policeRadioLine, sideOf } from '../src/game/policeRadio';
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
  const listen = (sec: number, each?: () => void): string[] => {
    const said: string[] = [];
    for (let i = 0; i < Math.round(sec / DT); i++) {
      each?.();
      world.stepFixed(DT, 0);
      for (const e of world.events.read(PoliceRadioEvent)) said.push(e.kind);
    }
    return said;
  };
  return { state, listen, send, block };
}

describe('what the police say over the radio', () => {
  test('a car that is sent, but not one line for each of many', () => {
    const { listen, send } = setup();
    expect(listen(RADIO.againSec - 1, send)).toEqual(['sent']);
    expect(listen(2, send)).toEqual(['sent']);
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
      return Math.hypot(x - said[0].x, z - said[0].z);
    }));
    expect(nearest).toBeLessThan(3);
  }, 30_000);
});

describe('the words', () => {
  const at = { x: 100, z: 100 };
  test('the side is as the driver sees it', () => {
    // Heading 0 faces -z, so +x is on the right; a quarter turn left faces -x.
    expect(sideOf(at, 0, 100, 0)).toBe('ahead');
    expect(sideOf(at, 0, 100, 200)).toBe('behind');
    expect(sideOf(at, 0, 200, 100)).toBe('right');
    expect(sideOf(at, 0, 0, 100)).toBe('left');
    expect(sideOf(at, Math.PI / 2, 0, 100)).toBe('ahead');
    expect(sideOf(at, Math.PI / 2, 100, 0)).toBe('right');
  });

  test('they say where, in round metres, and leave nothing unfilled', () => {
    for (const r of [0, 0.4, 0.99]) {
      const say = (kind: 'sent' | 'block' | 'lost', x: number, z: number) => policeRadioLine({ kind, x, z }, at, 0, () => r);
      expect(say('block', 100, -63)).toContain('150 m ahead');
      expect(say('block', 210, 100)).toContain('100 m to the right');
      expect(say('sent', 0, 100)).toContain('from the left');
      expect(say('sent', 100, 300)).toContain('from behind');
      for (const kind of ['sent', 'block', 'lost'] as const) expect(say(kind, 0, 0)).not.toMatch(/[{}]/);
    }
  });
});
