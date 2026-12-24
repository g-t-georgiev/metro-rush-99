import { describe, expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { policeTuningFor } from '@metro/sim/game/content/policeTuning';
import { pickRoadblockSite, type RoadblockSite, type RoadblockSlot } from '@metro/sim/game/policeTactics';
import { barriersBeside, groundBeside, type BarrierPose, type BesideRoad } from '@metro/sim/game/roadBarriers';
import { roadblockSlots } from '@metro/sim/game/roadblockShape';
import { driveToward } from '@metro/sim/sim/aiDriver';
import { Simulation } from '@metro/sim/sim/Simulation';

const CAR = { lengthM: 4.4, widthM: 1.96 };
const PLAYER_M = 1.9;
/** The narrowest car there is. */
const NARROWEST_M = 1.52;
const hard = policeTuningFor('professional').roadblock;

/** What a barrier covers across the road, outward from the kerb on its side. */
function covers(site: RoadblockSite, size: { widthM: number; depthM: number }, b: BarrierPose): { side: number; from: number; to: number } {
  const across = (b.z - site.z) * site.dirX - (b.x - site.x) * site.dirZ;
  const c = Math.abs(-Math.cos(b.yawRad) * site.dirZ - Math.sin(b.yawRad) * site.dirX);
  const reach = (size.widthM * c + size.depthM * Math.sqrt(Math.max(0, 1 - c * c))) / 2;
  const out = Math.abs(across) - site.halfWidth!;
  return { side: Math.sign(across), from: out - reach, to: out + reach };
}

describe('closing the pavement beside a roadblock', () => {
  const site: RoadblockSite = { x: 0, z: 0, dirX: 0, dirZ: -1, halfWidth: 6 };
  const size = { widthM: 1.6, depthM: 0.5 };
  const slots: RoadblockSlot[] = [{ x: 1, z: 0.8, headingRad: Math.PI / 2 }];
  const upTo = (m: number): BesideRoad => ({ wallAt: () => Math.min(4, m), standsAt: () => true });

  test('leaves no gap a car fits through, whatever room there is up to the wall', () => {
    for (let room = 0.6; room <= 4; room += 0.05) {
      const all = barriersBeside(site, slots, CAR, size, 4, hard.maxGapM, upTo(room)).map((b) => covers(site, size, b));
      for (const side of [-1, 1]) {
        const row = all.filter((c) => c.side === side).sort((a, b) => a.from - b.from);
        expect(row[0].from).toBeCloseTo(0, 1); // from the kerb on
        let at = 0;
        for (const c of row) {
          expect(c.from - at).toBeLessThan(NARROWEST_M);
          expect(c.from).toBeGreaterThan(at - 0.05); // beside the last, not in it
          at = c.to;
        }
        expect(room - at).toBeLessThan(NARROWEST_M);
        expect(at).toBeLessThan(room + 0.05); // not in the wall
      }
    }
  });

  test('stays out of water and other roads, and there is none where the difficulty asks for none', () => {
    const wet: BesideRoad = { wallAt: () => 4, standsAt: (x) => Math.abs(x) < 8 };
    for (const b of barriersBeside(site, slots, CAR, size, 4, hard.maxGapM, wet)) expect(covers(site, size, b).to).toBeLessThan(2.05);
    expect(barriersBeside(site, slots, CAR, size, policeTuningFor('amateur').roadblock.closeBesideM, hard.maxGapM, upTo(4))).toEqual([]);
  });
});

describe('barriers in the cities', () => {
  for (const id of ['midtown', 'chicago']) {
    test(`${id}: every street that can be blocked is closed beside the cars too, clear of walls`, () => {
      const { city } = new Simulation({ level: getLevel(id), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
      const { nodes, edges = [] } = city.roadGraph;
      const ground = groundBeside(city);
      let blocks = 0;
      edges.forEach((e, i) => {
        const [a, b] = [nodes[e.a], nodes[e.b]];
        const site = pickRoadblockSite(city.roadGraph, { x: a.x, y: a.y ?? 0, z: a.z }, b.x - a.x, b.z - a.z, hard);
        if (!site || Math.abs(site.y ?? 0) > 0.1) return;
        const slots = roadblockSlots(site, CAR, PLAYER_M, hard, createRng(i));
        if (!slots) return;
        blocks++;
        const poses = barriersBeside(site, slots, CAR, city.roadBarriers.size, hard.closeBesideM, hard.maxGapM, ground);
        expect(poses.length).toBeLessThanOrEqual(6);
        for (const p of poses) {
          expect(city.isStreetAt(p.x, p.z)).toBe(false);
          expect(city.getSurfaceAt(p.x, p.z, 0.5)).not.toBe('water');
          const c = covers(site, city.roadBarriers.size, p);
          expect(c.from).toBeGreaterThan(-0.05);
          expect(c.to).toBeLessThan(hard.closeBesideM + 0.05);
        }
      });
      expect(blocks).toBeGreaterThan(1000);
    }, 30_000);
  }
});

describe('a roadblock with its barriers', () => {
  test('stands: the parked cars do not push the barriers over', () => {
    const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.traffic.density = 0;
    sim.roamers.enabled = false;
    sim.police.enabled = false;
    const { city, ecs } = sim;
    const { nodes, edges = [] } = city.roadGraph;
    const cops = ecs.query(PoliceBrainComponent, KinematicBodyComponent);
    const first = ecs.requireComponent(cops[0], KinematicBodyComponent).body;
    const size = { lengthM: 2 * first.halfLength!, widthM: 2 * first.halfWidth! };
    let atKerb = 0;
    for (let i = 0; i < edges.length && atKerb < 12; i += 7) {
      const [a, b] = [nodes[edges[i].a], nodes[edges[i].b]];
      const at = pickRoadblockSite(city.roadGraph, { x: a.x, y: a.y ?? 0, z: a.z }, b.x - a.x, b.z - a.z, hard);
      const slots = at && Math.abs(at.y ?? 0) < 0.1 ? roadblockSlots(at, size, PLAYER_M, hard, createRng(i)) : null;
      if (!at || !slots || slots.length > cops.length) continue;
      const poses = barriersBeside(at, slots, size, city.roadBarriers.size, hard.closeBesideM, hard.maxGapM, groundBeside(city));
      // Those where a car stands right at the kerb, which pushes the row out.
      if (!poses.some((p) => { const { from } = covers(at, city.roadBarriers.size, p); return from > 0.02 && from < 0.3; })) continue;
      atKerb++;
      cops.forEach((id, k) => {
        const { body } = ecs.requireComponent(id, KinematicBodyComponent);
        const slot = slots[k] ?? { x: -1700 + k * 12, z: -1700, headingRad: 0 };
        Object.assign(body.position, { x: slot.x, y: 0.65, z: slot.z });
        Object.assign(body.velocity, { x: 0, y: 0, z: 0 });
        body.headingRad = slot.headingRad;
        ecs.requireComponent(id, ActiveComponent).active = k < slots.length;
        ecs.requireComponent(id, SteeringComponent).stop();
      });
      city.roadBarriers.clear();
      city.roadBarriers.setOut(poses);
      for (let t = 0; t < 30; t++) sim.step(1 / 60);
      const out = city.roadBarriers.props.filter((p) => !p.stored);
      expect(out.length).toBe(poses.length);
      expect(out.filter((p) => p.jointBroken).length).toBe(0);
    }
    expect(atKerb).toBe(12);
  }, 30_000);
});

describe('driving at a police barrier', () => {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.traffic.density = 0;
  sim.roamers.enabled = false;
  sim.police.enabled = false;
  const { vehicle, city } = sim;
  const { x, z, yawRad } = sim.missions.getCurrentMission().spawn;
  const [fx, fz] = [-Math.sin(yawRad), -Math.cos(yawRad)];
  const input = { throttle: 0, brake: 0, steer: 0, handbrake: false };

  /** Straight on at `speedMs`, with a barrier 20 m ahead whose near end is `clearM` off the car's side. */
  const drive = (speedMs: number, clearM: number | null) => {
    city.roadBarriers.clear();
    const off = (city.roadBarriers.size.widthM + 2 * vehicle.config.halfWidth) / 2 + (clearM ?? 0);
    if (clearM !== null) city.roadBarriers.setOut([{ x: x + fx * 20 - fz * off, z: z + fz * 20 + fx * off, yawRad }]);
    vehicle.reset(x, 0.6, z, yawRad);
    vehicle.repairAll();
    vehicle.velocity.x = fx * speedMs;
    vehicle.velocity.z = fz * speedMs;
    const smashed = vehicle.propsSmashed;
    let slowest = Infinity;
    for (let t = 0; t < 6 && (vehicle.position.x - x) * fx + (vehicle.position.z - z) * fz < 26; t += 1 / 60) {
      driveToward(vehicle, { x: x + fx * 60, z: z + fz * 60, speed: speedMs, next: null, cornerAccel: 9 }, input);
      sim.setPlayerInput(input);
      sim.step(1 / 60);
      slowest = Math.min(slowest, Math.hypot(vehicle.velocity.x, vehicle.velocity.z));
    }
    return { slowest, health: vehicle.health, hits: vehicle.propsSmashed - smashed };
  };

  test('a car goes through it, slower and damaged, and passes 10 cm beside it untouched', () => {
    const free = drive(30, null);
    const hit = drive(30, -1.2);
    expect(hit.hits).toBe(1);
    expect(hit.slowest).toBeLessThan(free.slowest * 0.75);
    expect(hit.slowest).toBeGreaterThan(free.slowest * 0.5);
    expect(hit.health).toBeLessThan(free.health - 1);
    const beside = drive(30, 0.1);
    expect([beside.hits, beside.health]).toEqual([0, free.health]);
    expect(beside.slowest).toBeCloseTo(free.slowest, 3);
  });

  test('slowly, it costs no damage', () => {
    expect(drive(10, -1.2).health).toBe(drive(10, null).health);
  });

  test('in store it is in nobody\'s way, and one in view is not taken away', () => {
    city.roadBarriers.clear();
    city.propGrid.rebuild();
    const kinds = () => city.propGrid.query(x, z, 40, []).filter((p) => p.kind === 'barrier').length;
    expect(kinds()).toBe(0);
    city.roadBarriers.setOut([{ x: x + 5, z, yawRad: 0 }, { x: x + 15, z, yawRad: 0 }]);
    city.propGrid.rebuild();
    expect(kinds()).toBe(2);
    for (let i = 0; i < city.roadBarriers.props.length; i++) city.roadBarriers.clearUnseen((px) => px < x + 10);
    city.propGrid.rebuild();
    expect(kinds()).toBe(1);
    sim.startMission(sim.missions.getCurrentMission().id);
    expect(city.roadBarriers.props.every((p) => p.stored)).toBe(true);
  });
});
