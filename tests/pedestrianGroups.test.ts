import { describe, expect, test } from 'bun:test';
import { ContentFormat } from '@metro/content';
import { PedestrianBrainComponent, PedestrianCompanionComponent } from '@metro/sim/ecs/components';
import { AgentCrashEvent, ShoutEvent } from '@metro/sim/ecs/events';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { PEOPLE_TUNING } from '@metro/sim/game/content/peopleTuning';
import { clearSpot, stepClear } from '@metro/sim/game/pedestrianRules';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
const { fear: FEAR, groups: GROUPS, shout: SHOUT } = PEOPLE_TUNING;

/** A city with the player's car parked, so it scares nobody by itself. */
function city(id = 'chicago') {
  const sim = new Simulation({ level: getLevel(id), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
  const ids = sim.ecs.query(PedestrianBrainComponent);
  return { sim, ids, peds: ids.map((p) => sim.ecs.requireComponent(p, PedestrianBrainComponent)) };
}

const car = (x: number, vx: number) => ({ x, z: 0, vx, vz: 0, y: 0.8, fx: 1, fz: 0, halfWidth: 0.9, halfLength: 2 });

describe('slipping clear of a vehicle', () => {
  test('only from one that would touch them, and to the nearer side', () => {
    expect(stepClear(8, 0.3, 0, 0, car(0, 10), DT)).toBeNull();
    expect(stepClear(3, 2, 0, 0, car(0, 20), DT)).toBeNull();
    expect(stepClear(-4, 0, 0, 0, car(0, 20), DT)).toBeNull();
    expect(stepClear(5, 0.3, 0, 0, { ...car(0, 20), y: 7 }, DT)).toBeNull();
    const to = stepClear(5, 0.3, 0, 0, car(0, 20), DT);
    expect(to?.x).toBeCloseTo(5, 5);
    expect(to?.z).toBeGreaterThan(0.3);
  });

  test('step by step they are out of its way before it is there', () => {
    for (const speed of [3, 15, 40, 60]) {
      for (const side of [-0.8, 0, 0.5]) {
        let z = side;
        for (let x = -30; x < 10; x += speed * DT) {
          z = stepClear(0, z, 0, 0, car(x, speed), DT)?.z ?? z;
          const next = x + speed * DT;
          expect(Math.abs(next) < 2 && Math.abs(z) < 0.9).toBe(false);
        }
      }
    }
  });

  test('the other side when the nearer one is a wall', () => {
    const to = stepClear(5, 0.3, 0, 0, car(0, 20), DT, (_x, z) => z > 1);
    expect(to?.z).toBeLessThan(0.3);
  });
});

describe('nobody is ever run over', () => {
  test('someone between two cars that crash into each other is clear of both', () => {
    const [left, right] = [{ ...car(0, 20), z: -0.8 }, { ...car(0, -20), z: 0.8 }];
    const to = clearSpot(0, 0.1, [left, right])!;
    for (const h of [left, right]) expect(clearSpot(to.x, to.z, [h])).toBeNull();
    expect(Math.hypot(to.x, to.z)).toBeLessThan(3.5);
    expect(clearSpot(0, 3, [left, right])).toBeNull();
  });

  for (const id of ['midtown', 'chicago']) {
    test(`driving straight at people in ${id}, turning after them and swerving in late`, () => {
      const { sim, peds } = city(id);
      const v = sim.vehicle;
      const { halfWidth, halfLength } = v.config;
      for (let i = 0; i < 60; i++) sim.step(DT);
      let runs = 0;
      let touched = 0;
      for (let k = 0; runs < 40; k++) {
        const target = peds[(k * 37) % peds.length];
        const speed = [8, 15, 25, 40, 55][runs % 5];
        const way = runs % 3;
        const from = k * 2.4;
        const dist = Math.max(20, speed * 0.9);
        let [ux, uz] = [Math.sin(from), Math.cos(from)];
        let x = target.position.x - ux * dist + (way === 2 ? uz * 3.2 : 0);
        let z = target.position.z - uz * dist - (way === 2 ? ux * 3.2 : 0);
        const walls = sim.city.spatialGrid.queryRadius(target.position.x, target.position.z, dist, []);
        if (walls.some((c) => c.kind === 'box' && c.max.y > 1 && !c.turn && c.min.x < Math.max(x, target.position.x) && c.max.x > Math.min(x, target.position.x) && c.min.z < Math.max(z, target.position.z) && c.max.z > Math.min(z, target.position.z)) && k < 400) continue;
        runs++;
        const hit = new Set<PedestrianBrainComponent>();
        for (let i = 0; i < (dist / speed + 0.5) * 60; i++) {
          const [dx, dz] = [target.position.x - x, target.position.z - z];
          let turn = 0;
          if (dx * ux + dz * uz > 0 && (way === 1 || (way === 2 && Math.hypot(dx, dz) < speed * 0.7 + 3))) {
            const now = Math.atan2(ux, uz);
            const off = Math.atan2(dx, dz) - now;
            const most = Math.min(1.4, 11 / speed);
            turn = Math.max(-most, Math.min(most, Math.atan2(Math.sin(off), Math.cos(off)) * 60));
            [ux, uz] = [Math.sin(now + turn * DT), Math.cos(now + turn * DT)];
          }
          const yaw = Math.atan2(-ux, -uz);
          Object.assign(v.position, { x, y: 0.6, z });
          Object.assign(v.velocity, { x: ux * speed, y: 0, z: uz * speed });
          Object.assign(v.rotation, { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });
          v.angularVelocity.y = turn;
          sim.step(DT);
          x += ux * speed * DT;
          z += uz * speed * DT;
          // Where the car really is: beside a building the physics has pushed it out of the wall.
          const { x: qx, y: qy, z: qz, w: qw } = v.rotation;
          const [fx, fz] = [-2 * (qx * qz + qw * qy), 2 * (qx * qx + qy * qy) - 1];
          for (const p of peds) {
            const [px, pz] = [p.position.x - v.position.x, p.position.z - v.position.z];
            if (Math.abs(px * fx + pz * fz) < halfLength && Math.abs(px * fz - pz * fx) < halfWidth) hit.add(p);
          }
        }
        touched += hit.size;
        for (let i = 0; i < 10; i++) sim.step(DT);
      }
      expect(touched).toBe(0);
    }, 60_000);
  }
});

describe('friends', () => {
  test('about the asked share of walkers go with someone, and they stay together', () => {
    const { sim, ids, peds } = city();
    const walkers = sim.population.walkers;
    const inGroup = new Set(walkers.flatMap((w, i) => (w.with ? [i, w.with.walker] : [])));
    expect(inGroup.size / walkers.length).toBeGreaterThan(GROUPS.share - 0.2);
    expect(inGroup.size / walkers.length).toBeLessThan(GROUPS.share + 0.2);
    let apart = 0;
    let looked = 0;
    for (let i = 0; i < 60 * 40; i++) {
      sim.step(DT);
      if (i % 60 !== 0) continue;
      ids.forEach((id, k) => {
        const with_ = sim.ecs.getComponent(id, PedestrianCompanionComponent);
        if (!with_) return;
        const lead = sim.ecs.requireComponent(with_.leader, PedestrianBrainComponent);
        looked++;
        if (Math.hypot(lead.position.x - peds[k].position.x, lead.position.z - peds[k].position.z) > GROUPS.waitM + 2) apart++;
      });
    }
    expect(looked).toBeGreaterThan(200);
    expect(apart / looked).toBeLessThan(0.02);
  }, 60_000);
});

describe('fear', () => {
  /** Three people in a row on open ground, `gap` apart, far from everyone else. */
  const row = (gap: number) => {
    const { sim, peds } = city();
    const three = peds.filter((p) => p.pauseMaxSec > 0).slice(0, 3);
    three.forEach((p, i) => {
      const x = 5000 + i * gap;
      Object.assign(p.position, { x, y: 0, z: 5000 });
      Object.assign(p.homeA, { x, y: 0, z: 5000 });
      Object.assign(p.homeB, { x, y: 0, z: 5001 });
      p.pauseSec = 60;
    }, 60_000);
    return { sim, three };
  };
  const step = (sim: Simulation, sec: number) => {
    for (let i = 0; i < sec * 60; i++) sim.pedestrians.update(sim.ecs, { dt: DT, elapsedTime: i * DT, alpha: 1 } as never);
  };

  test('spreads to those near, weaker each time, and fades', () => {
    const { sim, three } = row(FEAR.spreadM - 1);
    three[0].fear = 1;
    step(sim, 0.5);
    expect(three[1].fear).toBeGreaterThan(0.4);
    expect(three[1].fear).toBeLessThan(three[0].fear);
    expect(three[2].fear).toBeLessThan(three[1].fear);
    step(sim, FEAR.fadeSec + 0.5);
    expect(three.map((p) => p.fear)).toEqual([0, 0, 0]);
  }, 30_000);

  test('does not reach those further off', () => {
    const { sim, three } = row(FEAR.spreadM + 1);
    three[0].fear = 1;
    step(sim, 1);
    expect(three[1].fear).toBe(0);
  });

  test('a crash scares those near it, who turn to look', () => {
    const { sim, three } = row(FEAR.crashRangeM - 1);
    sim.ecs.events.send(AgentCrashEvent, new AgentCrashEvent(5000, 0.5, 5010, FEAR.crashMs + 1));
    step(sim, 1);
    expect(three[0].fear).toBeGreaterThan(0.5);
    expect(Math.cos(three[0].headingRad - Math.PI)).toBeGreaterThan(0.9);
    expect(three[2].fear).toBe(0);
  });

  test('a walker turns round once when the way leads to what scared them', () => {
    const { sim, ids, peds } = city();
    const p = peds.find((q, i) => q.pauseMaxSec === 0 && !q.crossing && !sim.ecs.hasComponent(ids[i], PedestrianCompanionComponent));
    if (!p) throw new Error('no walker');
    step(sim, 0.1);
    Object.assign(p.homeA, { x: 5000, y: 0, z: 5000 });
    Object.assign(p.homeB, { x: 5040, y: 0, z: 5000 });
    Object.assign(p.position, { x: 5020, y: 0, z: 5000 });
    p.crossing = null;
    // Near enough that they are not put down nearer to the player.
    Object.assign(sim.vehicle.position, { x: 5000, y: 0.6, z: 5100 });
    p.walkT = 0.5;
    p.walkDir = 1;
    p.fear = 1;
    Object.assign(p.scare, { x: 5030, z: 5000 });
    step(sim, 1);
    expect(p.walkDir).toBe(-1);
    expect(p.position.x).toBeLessThan(5020);
  });
});

describe('shouts', () => {
  test('every kind of pedestrian has a voice of ours', () => {
    for (const p of GAME_CONTENT.all(ContentFormat.Pedestrian)) expect(GAME_CONTENT.get(ContentFormat.Sound, p.voice ?? '')).toBeDefined();
  });

  test('someone who leaps for it shouts, and not again at once', () => {
    const { sim, peds } = city();
    const p = peds.find((q) => q.pauseMaxSec > 0);
    if (!p) throw new Error('no crowd');
    const v = sim.vehicle;
    let shouts = 0;
    for (let i = 0; i < 60 * 3; i++) {
      Object.assign(p.position, { x: 5000, z: 5000 });
      Object.assign(v.position, { x: 5000, y: 0.6, z: 5010 });
      Object.assign(v.velocity, { x: 0, y: 0, z: -15 });
      sim.pedestrians.update(sim.ecs, { dt: DT, elapsedTime: i * DT, alpha: 1 } as never);
      sim.ecs.events.swap();
      shouts += sim.ecs.events.read(ShoutEvent).filter((s) => Math.hypot(s.x - 5000, s.z - 5000) < 3).length;
    }
    expect(SHOUT.restSec).toBeGreaterThan(3);
    expect(shouts).toBe(1);
  });
});
