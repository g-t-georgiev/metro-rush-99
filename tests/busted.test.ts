import { beforeEach, describe, expect, test } from 'bun:test';
import { KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { distanceToEdge } from '@metro/sim/game/roadNetwork';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { MISSION_RULES } from '@metro/sim/game/content/missionRules';
import { copBeside } from '@metro/sim/ecs/police/copBeside';
import { POLICE_TUNING } from '@metro/sim/game/content/policeTuning';
import { Simulation } from '@metro/sim/sim/Simulation';
import { CHASING } from './policeJobs';

const DT = 1 / 60;
const BUST = POLICE_TUNING.bust;
const level = getLevel('midtown-classic')!;
let sim: Simulation;

const cops = () => sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent);
const brain = (id: number) => sim.ecs.requireComponent(id, PoliceBrainComponent);
/** Holds a chasing cop just behind the player for `sec`; returns what happened. */
function press(sec: number, awayM = 5): { busted: number; released: number } {
  const out = { busted: 0, released: 0 };
  const [cop] = cops();
  for (let t = 0; t < sec; t += DT) {
    const { x, y, z } = sim.vehicle.position;
    const { body } = sim.ecs.requireComponent(cop, KinematicBodyComponent);
    Object.assign(body.position, { x: x + awayM, y, z });
    Object.assign(body.velocity, { x: 0, y: 0, z: 0 });
    Object.assign(brain(cop), { ...CHASING, heatTimer: 5 });
    const e = sim.step(DT);
    if (e.busted) out.busted++;
    if (e.released) {
      out.released++;
      break;
    }
  }
  return out;
}

beforeEach(() => {
  sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.startMission(level.missions.find((m) => m.kind === 'cruise')!.id);
  sim.bustAllowed = true;
  sim.bust.inFreeRoam = true;
  // No street racer may knock the parked player off the spot.
  sim.roamers.enabled = false;
});

describe('busted, where the rule is on', () => {
  test('a cop beside a stopped car counts down, and getting clear winds it back', () => {
    expect(sim.bustLeftSec).toBeNull();
    press(BUST.holdSec / 2);
    expect(sim.bustLeftSec!).toBeLessThan(BUST.holdSec * 0.6);
    press(BUST.holdSec, BUST.rangeM + 6);
    expect(sim.bustLeftSec).toBeNull();
    expect(sim.busted).toBe(false);
  });

  test('caught: held, then put on a street nearby in a sound car, keeping what was won', () => {
    sim.vehicle.propsSmashed = 7;
    sim.vehicle.health = 30;
    const from = { ...sim.vehicle.position };
    expect(press(BUST.holdSec + 0.5)).toEqual({ busted: 1, released: 0 });
    expect(sim.busted).toBe(true);
    // Flooring it does nothing now.
    sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
    expect(press(1).released).toBe(0);
    expect(Math.abs(sim.vehicle.forwardSpeedMs)).toBeLessThan(0.5);
    expect(press(BUST.showSec).released).toBe(1);

    const p = sim.vehicle.position;
    const away = Math.hypot(p.x - from.x, p.z - from.z);
    expect(away).toBeGreaterThan(BUST.minAwayM - 10);
    expect(away).toBeLessThan(BUST.maxAwayM + 10);
    const { nodes, edges } = sim.city.roadGraph;
    expect(edges!.some((e) => distanceToEdge(nodes, e, p.x, p.z) < e.halfWidth)).toBe(true);
    expect([sim.vehicle.health, sim.vehicle.propsSmashed, sim.busted]).toEqual([100, 7, false]);
    expect(sim.rewind.availableSeconds).toBeLessThan(0.15);

    // The police let it go, and leave the player alone for a while.
    for (let i = 0; i < 30; i++) sim.step(DT);
    expect(cops().some((id) => brain(id).chasing)).toBe(false);
    expect(sim.vehicle.forwardSpeedMs).toBeGreaterThan(1);
  });

  test('a cop who comes for a parked car stops beside it and catches it the first time', () => {
    const [cop] = cops();
    const { body } = sim.ecs.requireComponent(cop, KinematicBodyComponent);
    const { x, y, z } = sim.vehicle.position;
    const spawn = sim.missions.getCurrentMission().spawn;
    Object.assign(body.position, { x: x + Math.sin(spawn.yawRad) * 40, y, z: z + Math.cos(spawn.yawRad) * 40 });
    body.headingRad = spawn.yawRad;
    Object.assign(brain(cop), { ...CHASING, heatTimer: 10 });
    let sec = 0;
    while (!sim.busted && sec < 12) {
      sim.step(DT);
      sec += DT;
    }
    expect(sec).toBeLessThan(8);
  });

  test('never in a mission, or while others are in the room', () => {
    sim.bustAllowed = false;
    expect(press(BUST.holdSec + 1).busted).toBe(0);
    sim.bustAllowed = true;
    sim.startMission(level.missions.find((m) => m.kind === 'blitz')!.id);
    expect(press(BUST.holdSec + 1).busted).toBe(0);
  });

  test('starting a mission ends it at once', () => {
    press(BUST.holdSec + 0.5);
    expect(sim.busted).toBe(true);
    sim.startMission(level.missions.find((m) => m.kind === 'blitz')!.id);
    expect(sim.busted).toBe(false);
    expect(sim.police.arresting).toBe(false);
  });
});

describe('an event with its own rule for an arrest', () => {
  type Rule = 'off' | 'failed' | 'restart-nearby';
  /** Drives off in a mission of this kind that has the rule. */
  const start = (kind: string, arrest: Rule) => {
    const missions = level.missions.map((m) => (m.kind === kind ? { ...m, arrest } : m));
    sim = new Simulation({ level: { ...level, missions }, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.bustAllowed = true;
    sim.roamers.enabled = false;
    sim.startMission(missions.find((m) => m.kind === kind)!.id);
    sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
    sim.step(DT);
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
  };

  test('restart nearby: held and let go, and the event goes on with what was done', () => {
    start('rampage', 'restart-nearby');
    sim.vehicle.propsSmashed += 4;
    expect(press(BUST.holdSec + 0.5).busted).toBe(1);
    expect(press(BUST.showSec + 0.5).released).toBe(1);
    const { x, y, z } = sim.vehicle.position;
    const hud = sim.missions.getHudState({ x, y, z }, { x: 0, y: 0, z: -1 });
    expect([hud.status, hud.smashProgress]).toEqual(['active', 4]);
  });

  test('failed: the event is over, and nobody is moved', () => {
    start('blitz', 'failed');
    const from = { ...sim.vehicle.position };
    const out = press(MISSION_RULES.arrest.holdSec + 1);
    expect(out).toEqual({ busted: 0, released: 0 });
    expect(sim.missions.snapshot()).toMatchObject({ status: 'failed', failReason: 'busted' });
    expect(Math.hypot(sim.vehicle.position.x - from.x, sim.vehicle.position.z - from.z)).toBeLessThan(5);
  });

  test('a cop on another level arrests nobody, by either rule', () => {
    const { vehicle } = sim;
    const [cop] = cops();
    const above = (upM: number) => {
      const { x, y, z } = vehicle.position;
      Object.assign(sim.ecs.requireComponent(cop, KinematicBodyComponent).body.position, { x: x + 4, y: y + upM, z });
      Object.assign(brain(cop), { ...CHASING, seesPlayer: true });
      return [BUST, MISSION_RULES.arrest].map((rule) => copBeside(sim.ecs, vehicle, rule));
    };
    expect(above(0)).toEqual([true, true]);
    expect(above(6)).toEqual([false, false]);
  });

  test('off: no arrests, even in a rampage with free roam\'s rule on', () => {
    start('rampage', 'off');
    sim.bust.inFreeRoam = true;
    expect(press(BUST.holdSec + 1).busted).toBe(0);
    expect(sim.missions.state).toBe('active');
  });
});
