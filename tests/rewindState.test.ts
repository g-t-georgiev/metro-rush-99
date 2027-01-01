import { describe, expect, test } from 'bun:test';
import { KinematicBodyComponent, PoliceBrainComponent, RivalBrainComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { Simulation } from '@metro/sim/sim/Simulation';
import { SmokePuffs } from '../src/engine/smoke';
import { SMOKE_LOOK } from '../src/game/content/smokeLook';
import { playerSmoke, policeSmoke, rewindSmoke } from '../src/game/damageSmoke';
import { CHASING, IN_BLOCK, ON_PATROL } from './policeJobs';

const DT = 1 / 60;
const STILL = { throttle: 0, brake: 0, steer: 0, handbrake: true };
const simOf = () => new Simulation({ level: getLevel('midtown')!, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
const drive = (sim: Simulation, sec: number, input = STILL, each?: () => void) => {
  for (let i = 0; i < Math.round(sec * 60); i++) {
    sim.setPlayerInput(input);
    each?.();
    sim.step(DT);
  }
};
/** Goes back `sec` seconds of play; `shown` is asked at every step on the way. */
const rewind = (sim: Simulation, sec: number, shown?: () => void) => {
  const to = sim.elapsedTime - sec;
  expect(sim.beginRewind()).toBe(true);
  while (sim.elapsedTime > to) {
    sim.stepRewind(DT, 2.5);
    shown?.();
  }
  sim.resumeRewind();
};
const copsOf = (sim: Simulation) =>
  sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent).map((id) => ({ id, brain: sim.ecs.requireComponent(id, PoliceBrainComponent), kin: sim.ecs.requireComponent(id, KinematicBodyComponent) }));

describe('a rewind puts back how hurt the player is', () => {
  const states: [string, (sim: Simulation) => void, (sim: Simulation) => void][] = [
    ['slammed after the chosen moment: whole again', () => {}, (s) => s.vehicle.applyDamageImpulse(30, 0, -1)],
    ['broken before it, repaired after: broken again', (s) => Object.assign(s.vehicle, { health: 40, engineHealth: 55 }), (s) => s.vehicle.repairAll()],
    ['badly broken before it, wrecked after: still running', (s) => Object.assign(s.vehicle, { health: 12 }), (s) => s.vehicle.applyDamageImpulse(80, 0, -1)],
    ['crippled at it, patched up after: crippled again', (s) => Object.assign(s.vehicle, { health: 0, disabledTimer: 4 }), (s) => s.vehicle.repairAll()],
  ];
  const sim = simOf();
  for (const [name, before, after] of states) {
    test(name, () => {
      sim.vehicle.repairAll();
      sim.rewind.clear();
      drive(sim, 1);
      before(sim);
      sim.step(DT);
      drive(sim, 0.5);
      const was = { health: sim.vehicle.health, engine: sim.vehicle.engineHealth, dents: [...sim.vehicle.deformLevels] };
      const at = sim.elapsedTime;
      drive(sim, 0.5);
      after(sim);
      drive(sim, 2);
      rewind(sim, sim.elapsedTime - at);
      expect(sim.vehicle.health).toBeCloseTo(was.health, 5);
      expect(sim.vehicle.engineHealth).toBeCloseTo(was.engine, 5);
      expect([...sim.vehicle.deformLevels]).toEqual(was.dents);
      expect(sim.vehicle.disabledTimer > 0).toBe(name.startsWith('crippled'));
    });
  }
});

describe('and everybody else', () => {
  test('a police car wrecked after the chosen moment drives again, one wrecked before it stays a wreck', () => {
    const sim = simOf();
    drive(sim, 1);
    const cops = copsOf(sim).filter((c) => c.kin.vehicle);
    const [early, late, hurt] = cops;
    // Near the player and far off: both count.
    expect(cops.length).toBeGreaterThanOrEqual(3);
    early.kin.vehicle!.applyDamageImpulse(90, 0, -1);
    early.kin.vehicle!.disabledTimer = 5;
    hurt.kin.vehicle!.health = 45;
    drive(sim, 1);
    expect(early.brain.wrecked).toBe(true);
    const at = sim.elapsedTime;
    const dents = [...early.kin.vehicle!.deformLevels];
    drive(sim, 1);
    late.kin.vehicle!.health = 0;
    late.kin.vehicle!.disabledTimer = 5;
    hurt.kin.vehicle!.health = 10;
    drive(sim, 1);
    expect(late.brain.wrecked).toBe(true);
    const shown: number[] = [];
    rewind(sim, sim.elapsedTime - at, () => shown.push(late.kin.vehicle!.health));
    expect(shown[0]).toBe(0);
    expect(shown[shown.length - 1]).toBe(100);
    expect([late.brain.wrecked, late.kin.vehicle!.health, late.kin.vehicle!.disabledTimer]).toEqual([false, 100, 0]);
    expect([early.brain.wrecked, early.kin.vehicle!.health]).toEqual([true, 0]);
    expect([...early.kin.vehicle!.deformLevels]).toEqual(dents);
    expect(hurt.kin.vehicle!.health).toBe(45);
  });

  test('the chase, its heat and who is on it are as they were', () => {
    const sim = simOf();
    drive(sim, 1);
    const calm = { heat: sim.police.heatLevel, anyone: sim.police.anyChasing };
    expect(calm).toEqual({ heat: 0, anyone: false });
    const at = sim.elapsedTime;
    drive(sim, 1);
    const { x, z } = sim.vehicle.position;
    const near = copsOf(sim).sort((a, b) => Math.hypot(a.kin.body.position.x - x, a.kin.body.position.z - z) - Math.hypot(b.kin.body.position.x - x, b.kin.body.position.z - z)).slice(0, 3);
    for (const { brain } of near) Object.assign(brain, { ...CHASING, heatTimer: 60 });
    drive(sim, 4);
    const during = { at: sim.elapsedTime, heat: sim.police.heatLevel, age: sim.police.state.chaseAgeSec };
    expect(during.heat).toBeGreaterThan(0);
    sim.police.state.heatLevel = 3;
    drive(sim, 3);

    rewind(sim, sim.elapsedTime - during.at);
    expect(sim.police.heatLevel).toBe(during.heat);
    expect(Math.abs(sim.police.state.chaseAgeSec - during.age)).toBeLessThan(0.3);
    expect(near.every((c) => c.brain.chasing)).toBe(true);

    rewind(sim, sim.elapsedTime - at);
    sim.step(DT);
    expect({ heat: sim.police.heatLevel, anyone: sim.police.anyChasing }).toEqual(calm);
    expect(copsOf(sim).some((c) => c.brain.chasing)).toBe(false);
  }, 30_000);

  test('a roadblock set up after the chosen moment is gone with its barriers, one lifted since stands again', () => {
    const sim = simOf();
    drive(sim, 1);
    const [a, b, chaser] = copsOf(sim);
    Object.assign(chaser.brain, { ...CHASING, heatTimer: 60 });
    const before = sim.elapsedTime;
    drive(sim, 1);
    const slots = [a, b].map(({ kin }) => ({ x: kin.body.position.x, z: kin.body.position.z }));
    const site = { x: slots[0].x, z: slots[0].z, dirX: 1, dirZ: 0 } as never;
    for (const { brain, kin } of [a, b]) {
      Object.assign(brain, IN_BLOCK);
      kin.body.velocity.x = kin.body.velocity.z = 0;
    }
    sim.police.roadblock = { site, cops: [a.id, b.id], slots, age: 0 };
    const barriers = sim.city.roadBarriers!;
    barriers.setOut([{ x: slots[0].x + 5, z: slots[0].z, yawRad: 0.4 }]);
    const out = () => barriers.props.filter((p) => !p.stored).length;
    expect(out()).toBe(1);
    sim.rewind.recordIfDue(sim, true);
    const stood = sim.elapsedTime;
    sim.step(DT);
    sim.police.roadblock = null;
    for (const { brain } of [a, b]) Object.assign(brain, ON_PATROL);
    barriers.clear();
    drive(sim, 1);

    rewind(sim, sim.elapsedTime - stood);
    expect(out()).toBe(1);
    expect(sim.police.roadblock).not.toBeNull();
    expect([a.brain.roadblock, b.brain.roadblock]).toEqual([true, true]);

    rewind(sim, sim.elapsedTime - before);
    expect(out()).toBe(0);
    expect(sim.police.roadblock).toBeNull();
    expect([a.brain.roadblock, b.brain.roadblock]).toEqual([false, false]);
  });

  test('rivals are where they were on the course, near and far, and race on', () => {
    const sim = simOf();
    const race = getLevel('midtown')!.missions.find((m) => m.id === 'checkpoint-east-side-dash')!;
    sim.startMission(race.id);
    const rivals = () => sim.ecs.query(RivalBrainComponent, KinematicBodyComponent).map((id) => ({ r: sim.ecs.requireComponent(id, RivalBrainComponent), p: sim.ecs.requireComponent(id, KinematicBodyComponent).body.position }));
    // The player only starts the clock, then stays: the others get far ahead.
    drive(sim, 0.5, { throttle: 1, brake: 0, steer: 0, handbrake: false });
    drive(sim, 20);
    const note = () => rivals().map(({ r, p }) => ({ gate: r.checkpointIndex, lap: r.lap, finished: r.finished, x: p.x, z: p.z }));
    const was = note();
    const at = sim.elapsedTime;
    drive(sim, 18);
    const later = note();
    expect(later.some((l, i) => l.gate > was[i].gate)).toBe(true);
    rewind(sim, sim.elapsedTime - at);
    const { x: px, z: pz } = sim.vehicle.position;
    expect(was.some((w) => Math.hypot(w.x - px, w.z - pz) > 160)).toBe(true);
    for (const [i, now] of note().entries()) {
      expect([now.gate, now.lap, now.finished]).toEqual([was[i].gate, was[i].lap, was[i].finished]);
      expect(Math.hypot(now.x - was[i].x, now.z - was[i].z)).toBeLessThan(4);
    }
    drive(sim, 18);
    // About as far as the first time.
    const again = note();
    expect(again.reduce((n, l) => n + l.gate, 0)).toBeGreaterThanOrEqual(later.reduce((n, l) => n + l.gate, 0) - 2);
  }, 60_000);

  test('traffic goes back to the road it was on, with its plan for it', () => {
    const sim = simOf();
    drive(sim, 2);
    const cars = () => sim.ecs.query(TrafficBrainComponent, RouteFollowerComponent, KinematicBodyComponent).map((id) => ({ route: sim.ecs.requireComponent(id, RouteFollowerComponent), p: sim.ecs.requireComponent(id, KinematicBodyComponent).body.position }));
    const note = () => cars().map(({ route, p }) => ({ from: route.currentNodeId, to: route.targetNodeId, x: p.x, z: p.z }));
    const was = note();
    const at = sim.elapsedTime;
    drive(sim, 15);
    expect(note().filter((n, i) => n.to !== was[i].to).length).toBeGreaterThan(3);
    rewind(sim, sim.elapsedTime - at);
    const now = note();
    // Someone who came to a junction within the last fifth of a second may be on either side of it.
    expect(now.filter((n, i) => n.from !== was[i].from || n.to !== was[i].to).length).toBeLessThanOrEqual(3);
    expect(now.filter((n, i) => Math.hypot(n.x - was[i].x, n.z - was[i].z) > 4).length).toBeLessThanOrEqual(3);
  }, 30_000);
});

describe('smoke while time runs back', () => {
  /** As `SmokePuffs.damage` shades it. */
  const shadeOf = (health: number) => (health < 0.25 ? 'black' : health < 0.5 ? 'gray' : 'white');
  const shades = (puffs: { health: number }[]) => [...new Set(puffs.map((p) => shadeOf(p.health)))];
  const eye = { x: 0, z: 0 };

  for (const [name, health, disabledSec, shade] of [['worn', 60, 0, 'white'], ['broken', 40, 0, 'gray'], ['badly broken', 12, 0, 'black'], ['crippled', 0, 20, 'black']] as const) {
    test(`${name} then, whole now: ${shade} smoke on the way back and after`, () => {
      const sim = simOf();
      drive(sim, 1);
      Object.assign(sim.vehicle, { health, disabledTimer: disabledSec });
      drive(sim, 1);
      const at = sim.elapsedTime;
      drive(sim, 1);
      sim.vehicle.repairAll();
      drive(sim, 2);
      const back: { health: number; car: number }[] = [];
      rewind(sim, sim.elapsedTime - at, () => rewindSmoke(sim.ecs, sim.vehicle, eye, (_x, _y, _z, h) => back.push({ health: h, car: sim.vehicle.health })));
      expect(back.length).toBeGreaterThan(10);
      // None from the moments when it was whole.
      expect(back.every((p) => p.car === health)).toBe(true);
      expect(shades(back)).toEqual([shade]);
      const after: { health: number }[] = [];
      drive(sim, 1, STILL, () => playerSmoke(sim.vehicle, (_x, _y, _z, h) => after.push({ health: h })));
      expect(after.length).toBeGreaterThan(10);
      expect(shades(after)).toEqual([shade]);
    });
  }

  test('slammed now, whole then: it stops smoking on the way back, and stays that way', () => {
    const sim = simOf();
    drive(sim, 2);
    const at = sim.elapsedTime;
    drive(sim, 1);
    sim.vehicle.health = 20;
    drive(sim, 1);
    const back: number[] = [];
    rewind(sim, sim.elapsedTime - at, () => rewindSmoke(sim.ecs, sim.vehicle, eye, () => back.push(sim.vehicle.health)));
    expect(back.length).toBeGreaterThan(5);
    expect(back.every((h) => h === 20)).toBe(true);
    let after = 0;
    drive(sim, 1, STILL, () => playerSmoke(sim.vehicle, () => after++));
    expect(after).toBe(0);
  });

  test('a police car wrecked since smokes black at first, and no more once it drives again', () => {
    const sim = simOf();
    drive(sim, 1);
    const at = sim.elapsedTime;
    drive(sim, 1);
    const cop = copsOf(sim).find((c) => c.kin.vehicle)!;
    cop.kin.vehicle!.health = 0;
    cop.kin.vehicle!.disabledTimer = 5;
    drive(sim, 1);
    const near = cop.kin.body.position;
    const back: number[] = [];
    rewind(sim, sim.elapsedTime - at, () => rewindSmoke(sim.ecs, sim.vehicle, near, (_x, _y, _z, h) => back.push(h)));
    expect(back.length).toBeGreaterThan(5);
    expect(back.every((h) => h === 0)).toBe(true);
    let after = 0;
    drive(sim, 1, STILL, () => policeSmoke(sim.ecs, near, () => after++));
    expect(after).toBe(0);
  });

  test('a puff comes down to the bonnet it left, growing smaller, and goes', () => {
    const puffs: { at: number[]; size: number }[] = [];
    const smoke = new SmokePuffs(SMOKE_LOOK);
    smoke.damage(10, 1, -5, 0.4, undefined, true);
    for (let i = 0; i < 80; i++) {
      smoke.step(-DT, { x: 40, y: 2, z: 0 });
      if (smoke.count === 0) break;
      puffs.push({ at: [...smoke.data.subarray(0, 3)], size: smoke.data[3] });
    }
    const heights = puffs.map((p) => p.at[1]);
    expect(puffs.every((p, i) => i === 0 || p.size < puffs[i - 1].size)).toBe(true);
    expect(heights.length).toBeGreaterThanOrEqual(Math.floor(SMOKE_LOOK.damage.lifeSec * 60) - 2);
    expect(heights.length).toBeLessThanOrEqual(Math.ceil(SMOKE_LOOK.damage.lifeSec * 60));
    expect(heights.every((h, i) => i === 0 || h < heights[i - 1])).toBe(true);
    expect(heights[0]).toBeGreaterThan(2.5);
    expect(Math.abs(heights[heights.length - 1] - 1.45)).toBeLessThan(0.15);
    expect(Math.hypot(puffs.at(-1)!.at[0] - 10, puffs.at(-1)!.at[2] + 5)).toBeLessThan(0.4);
  });
});

test('what the drivers had in mind takes little room, however long the drive', () => {
  const sim = simOf();
  drive(sim, 45, { throttle: 0.6, brake: 0, steer: 0.1, handbrake: false });
  expect(sim.rewind.memoryBytes).toBeGreaterThan(100_000);
  // Kept as objects it was about 40 MB.
  expect(sim.rewind.memoryBytes).toBeLessThan(8 * 1024 * 1024);
}, 30_000);
