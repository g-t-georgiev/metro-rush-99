import { beforeEach, describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, RivalBrainComponent, RoamerBrainComponent, TailTargetComponent } from '@metro/sim/ecs/components';
import { RESULT_NOTE } from '@metro/sim/ecs/freeRoamSystem';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { freeRoamOf, MissionManager, missionsFromLevel, type MissionKind } from '@metro/sim/game/missions';
import { Simulation } from '@metro/sim/sim/Simulation';
import { hudReadouts } from '../src/ui/hud/hudReadouts';
import { INITIAL_TELEMETRY } from '../src/ui/initialState';
import { CHASING } from './policeJobs';

const DT = 1 / 60;
const FWD = { x: 0, y: 0, z: -1 };
const level = getLevel('midtown-classic')!;
let sim: Simulation;

const start = (kind: MissionKind) => sim.startMission(level.missions.find((m) => m.kind === kind)!.id);
const run = (sec: number, each?: () => void) => {
  for (let t = 0; t < sec; t += DT) {
    each?.();
    sim.step(DT);
  }
};
const hud = () => sim.missions.getHudState(sim.vehicle.position, FWD);
/** The event being driven is lost, as when its clock runs out. */
const lose = () => {
  run(0.2);
  sim.missions.restore({ ...sim.missions.snapshot(), status: 'failed', failReason: 'time' });
  sim.step(DT);
};
/** Loses a blitz by wrecking the car. */
const wreck = () => {
  sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
  run(0.5);
  sim.setPlayerInput({ throttle: 0, brake: 1, steer: 0, handbrake: false });
  sim.vehicle.health = 0;
  sim.vehicle.disabledTimer = 2.6;
  sim.step(DT);
  expect(sim.missions.state).toBe('failed');
};

beforeEach(() => {
  sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.police.enabled = false;
});

describe('free roam is no event running', () => {
  test('from the moment an event is lost: streets open, no checkpoint or clock, street racers back', () => {
    const racersOut = () => sim.ecs.query(RoamerBrainComponent).some((id) => sim.ecs.requireComponent(id, ActiveComponent).active);
    start('circuit');
    run(0.5);
    const before = sim.missions.snapshot();
    expect([sim.missions.eventRunning, sim.city.circuitActive, racersOut()]).toEqual([true, true, false]);
    lose();
    expect([sim.missions.eventRunning, sim.city.circuitActive, hud().resultShown]).toEqual([false, false, true]);
    const shown = hudReadouts({ ...INITIAL_TELEMETRY, mission: hud() });
    expect([shown.stats, shown.time, shown.target, shown.warning]).toEqual([[], null, null, null]);
    run(1);
    expect(racersOut()).toBe(true);
    // Rewound into the event, it is on again, streets and all.
    sim.missions.restore(before);
    sim.step(DT);
    expect([sim.missions.eventRunning, sim.city.circuitActive]).toEqual([true, true]);
  });

  test('the result waits for the player to drive off, and the event can be started again', () => {
    const m = start('circuit');
    lose();
    run(RESULT_NOTE.minSec + 2);
    expect(hud().resultShown).toBe(true);
    sim.vehicle.position.x += RESULT_NOTE.driveOffM + 1;
    sim.step(DT);
    expect(hud().resultShown).toBe(false);
    expect(sim.missions.getCurrentMission()).toBe(sim.missions.freeRoam);
    expect(sim.startMission(m.id).id).toBe(m.id);
    expect([sim.missions.eventRunning, sim.city.circuitActive]).toEqual([true, true]);
  });

  test('an online race or a time trial keeps its streets and result', () => {
    start('circuit');
    sim.eventEndHeld = true;
    lose();
    run(RESULT_NOTE.minSec + 1);
    sim.vehicle.position.x += RESULT_NOTE.driveOffM + 1;
    sim.step(DT);
    expect([sim.city.circuitActive, hud().resultShown]).toEqual([true, true]);
  });

  test('its rivals leave once the player cannot see them', () => {
    start('circuit');
    lose();
    const rivals = () => sim.ecs.query(RivalBrainComponent).filter((id) => sim.ecs.requireComponent(id, ActiveComponent).active);
    expect(rivals().length).toBeGreaterThan(0);
    sim.missions.enterFreeRoam();
    for (const id of rivals()) sim.ecs.requireComponent(id, KinematicBodyComponent).body.position.x += 900;
    sim.step(DT);
    expect(rivals()).toEqual([]);
  });

  test('a wrecked car is patched up to half, and the step says so once', () => {
    start('blitz');
    wreck();
    let said = 0;
    for (let t = 0; t < 4; t += DT) if (sim.step(DT).repaired) said++;
    expect([said, sim.vehicle.health]).toEqual([1, 50]);
  });
});

describe('the city opens in free roam', () => {
  const others = () => [...sim.ecs.query(RivalBrainComponent), ...sim.ecs.query(TailTargetComponent)].filter((id) => sim.ecs.requireComponent(id, ActiveComponent).active);

  test.each(['midtown', 'chicago'])('%s: at its own start, no event, nobody on the grid', (id) => {
    const city = getLevel(id)!;
    sim = new Simulation({ level: city, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const cruise = city.missions.find((m) => m.kind === 'cruise')!;
    const at = city.entities.find((e) => e.kind === 'marker' && e.id === cruise.start) as { at: number[] };
    expect(Math.hypot(sim.vehicle.position.x - at.at[0], sim.vehicle.position.z - at.at[2])).toBeLessThan(0.1);
    run(0.2);
    expect([sim.missions.eventRunning, sim.missions.list().some((m) => m.kind === 'cruise'), others()]).toEqual([false, false, []]);
    // The first event follows on it.
    expect(sim.cycleMission().id).toBe(city.missions[0].id);
  });

  test('a city without a word on free roam: from where its first mission starts', () => {
    const missions = missionsFromLevel(level).filter((m) => m.kind !== 'cruise');
    const m = new MissionManager(missions);
    expect(m.eventRunning).toBe(false);
    expect(m.getCurrentMission()).toMatchObject({ id: freeRoamOf(missions).id, spawn: missions[0].spawn, checkpoints: [] });
    expect(m.list()).toEqual(missions);
  });

  test('an event can be left: the car stays, its streets open, and it can be started again', () => {
    const m = start('circuit');
    run(0.5);
    const from = { ...sim.vehicle.position };
    sim.leaveEvent();
    sim.step(DT);
    expect([sim.missions.eventRunning, sim.city.circuitActive, hud().resultShown]).toEqual([false, false, false]);
    expect(Math.hypot(sim.vehicle.position.x - from.x, sim.vehicle.position.z - from.z)).toBeLessThan(1);
    expect(sim.startMission(m.id).id).toBe(m.id);
    expect(sim.missions.eventRunning).toBe(true);
  });

  test('a rewind from free roam goes back into the event', () => {
    start('circuit');
    run(0.5);
    const before = sim.missions.snapshot();
    sim.leaveEvent();
    sim.missions.restore(before);
    expect(sim.missions.snapshot()).toEqual(before);
  });
});

describe('a chase in free roam', () => {
  test('several cops neither shove a parked car down the street nor let it drive off unfollowed', () => {
    sim.police.enabled = true;
    sim.roamers.enabled = false;
    sim.traffic.enabled = false;
    sim.bustAllowed = true;
    const { yawRad } = start('cruise').spawn;
    const { x, y, z } = sim.vehicle.position;
    const cops = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent).slice(0, 3);
    cops.forEach((id, i) => {
      const { body } = sim.ecs.requireComponent(id, KinematicBodyComponent);
      const back = 40 + i * 9;
      Object.assign(body.position, { x: x + Math.sin(yawRad) * back, y, z: z + Math.cos(yawRad) * back });
      body.headingRad = yawRad;
      Object.assign(sim.ecs.requireComponent(id, PoliceBrainComponent), { ...CHASING, heatTimer: 10 });
    });
    const holding = () => cops.filter((id) => sim.ecs.requireComponent(id, PoliceBrainComponent).holding).length;
    run(15);
    expect(Math.hypot(sim.vehicle.position.x - x, sim.vehicle.position.z - z)).toBeLessThan(2);
    expect(holding()).toBe(3);
    sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
    run(3);
    expect(holding()).toBe(0);
    expect(sim.police.anyChasing).toBe(true);
  });

  test('nobody is arrested: a cop stops beside a parked car, leaves a gap and stays on it', () => {
    sim.police.enabled = true;
    sim.roamers.enabled = false;
    sim.traffic.enabled = false;
    sim.bustAllowed = true;
    const spawn = start('cruise').spawn;
    const [cop] = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent);
    const { body } = sim.ecs.requireComponent(cop, KinematicBodyComponent);
    const brain = sim.ecs.requireComponent(cop, PoliceBrainComponent);
    const { x, y, z } = sim.vehicle.position;
    Object.assign(body.position, { x: x + Math.sin(spawn.yawRad) * 40, y, z: z + Math.cos(spawn.yawRad) * 40 });
    body.headingRad = spawn.yawRad;
    Object.assign(brain, { ...CHASING, heatTimer: 10 });
    let busted = 0;
    let hits = 0;
    for (let t = 0; t < 25; t += DT) {
      if (sim.step(DT).busted) busted++;
      if (t > 10 && sim.vehicle.lastImpactDeltaV > 0.5) hits++;
    }
    const gap = Math.hypot(body.position.x - sim.vehicle.position.x, body.position.z - sim.vehicle.position.z);
    expect([busted, hits, sim.bustLeftSec]).toEqual([0, 0, null]);
    expect(brain.chasing).toBe(true);
    expect(gap).toBeGreaterThan(4.6);
    expect(gap).toBeLessThan(12);
    expect(Math.hypot(body.velocity.x, body.velocity.z)).toBeLessThan(0.5);
  });
});
