import { describe, expect, test } from 'bun:test';
import { DIFFICULTY_TIERS, TIMES_OF_DAY } from '@metro/content';
import type { EntityId } from '@metro/shared';
import { ActiveComponent, PedestrianBrainComponent, PedestrianCompanionComponent } from '@metro/sim/ecs/components';
import type { StaticCollider } from '@metro/sim/engine/physics';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { walkerNear } from '@metro/sim/ecs/walkersNear';
import { getLevel } from '@metro/sim/game/content/levels';
import { PEOPLE_TUNING } from '@metro/sim/game/content/peopleTuning';
import { peopleOut } from '@metro/sim/game/streetFullness';
import { isSpotVisibleToPlayer } from '@metro/sim/game/trafficBubble';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
const { around: AROUND } = PEOPLE_TUNING;
const STILL = { throttle: 0, brake: 0, steer: 0, handbrake: true };

function city(id = 'midtown') {
  const sim = new Simulation({ level: getLevel(id), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.leaveEvent();
  const ids = [...sim.ecs.query(PedestrianBrainComponent)];
  const brain = (id: EntityId) => sim.ecs.requireComponent(id, PedestrianBrainComponent);
  const isOut = (id: EntityId) => sim.ecs.requireComponent(id, ActiveComponent).active;
  const away = (id: EntityId) => Math.hypot(brain(id).position.x - sim.vehicle.position.x, brain(id).position.z - sim.vehicle.position.z);
  /** The camera behind the car, looking `turn` radians to the side. */
  const look = (turn = 0) => {
    const { rotation: q, position: p } = sim.vehicle;
    const yaw = 2 * Math.atan2(q.y, q.w) + turn;
    const [fwdX, fwdZ] = [-Math.sin(yaw), -Math.cos(yaw)];
    const view = { camX: p.x - fwdX * 6, camZ: p.z - fwdZ * 6, fwdX, fwdZ, cosHalfFov: Math.cos(0.9), fogRangeM: 520 };
    sim.setBubbleView(view, 'noon', 1);
    return view;
  };
  const run = (sec: number, input: Parameters<Simulation['setPlayerInput']>[0] = STILL, each?: (view: ReturnType<typeof look>) => void) => {
    for (let i = 0; i < Math.round(sec * 60); i++) {
      const view = look();
      sim.setPlayerInput(input);
      sim.step(DT);
      each?.(view);
    }
  };
  return { sim, ids, brain, isOut, away, run };
}
const isWalker = (p: PedestrianBrainComponent) => p.pauseMaxSec === 0 && p.crossing === null;

describe('people live round the player', () => {
  test('the walkers come near, friends together, and the crowds stay', () => {
    const { sim, ids, brain, away, run } = city();
    const crowds = ids.filter((id) => brain(id).pauseMaxSec > 0).map((id) => ({ id, ...brain(id).position }));
    run(8);
    const walkers = ids.filter((id) => isWalker(brain(id)));
    expect(walkers.filter((id) => away(id) <= AROUND.beyondM + 10).length / walkers.length).toBeGreaterThan(0.85);
    for (const id of sim.ecs.query(PedestrianCompanionComponent)) {
      const lead = brain(sim.ecs.requireComponent(id, PedestrianCompanionComponent).leader).position;
      expect(Math.hypot(brain(id).position.x - lead.x, brain(id).position.z - lead.z)).toBeLessThan(12);
    }
    for (const { id, x, z } of crowds) expect(Math.hypot(brain(id).position.x - x, brain(id).position.z - z)).toBeLessThan(6);
  }, 60_000);

  test('nobody comes or goes in view, mirror included, nor comes where a quick look back would show it', () => {
    const { sim, ids, brain, run } = city('chicago');
    const scratch: StaticCollider[] = [];
    const last = ids.map((id) => ({ ...brain(id).position }));
    const seen: string[] = [];
    let moved = 0;
    run(15, { throttle: 0.7, brake: 0, steer: 0, handbrake: false }, (view) => {
      ids.forEach((id, i) => {
        const { x, z } = brain(id).position;
        if (Math.hypot(x - last[i].x, z - last[i].z) > 5) {
          moved++;
          const back = { ...view, fwdX: -view.fwdX, fwdZ: -view.fwdZ };
          const { x: atX, z: atZ } = sim.vehicle.position;
          // Where they were put must not show in a quick look back either; who leaves is over 300 m behind.
          for (const [v, p] of [[view, last[i]], [view, { x, z }], [back, { x, z }]] as const) {
            if (isSpotVisibleToPlayer(sim.city, v, atX, atZ, p.x, p.z, scratch)) seen.push(`${p.x.toFixed()}, ${p.z.toFixed()}`);
          }
        }
        last[i] = { ...brain(id).position };
      });
    });
    expect(moved).toBeGreaterThan(50);
    expect(seen).toEqual([]);
  }, 60_000);

  test('fewer are out if the time of day or the difficulty says so, and they come back', () => {
    for (const time of TIMES_OF_DAY) for (const tier of DIFFICULTY_TIERS) expect(peopleOut(time, tier)).toBeLessThanOrEqual(1);
    const { sim, ids, brain, isOut, run } = city();
    const all = ids.length;
    const out = () => ids.filter(isOut).length;
    sim.pedestrians.around.shareOut = () => 0.3;
    run(6);
    expect(out()).toBeLessThan(all * 0.75);
    expect(ids.filter((id) => !isOut(id)).every((id) => isWalker(brain(id)))).toBe(true);
    sim.pedestrians.around.shareOut = () => 1;
    run(8);
    expect(out()).toBeGreaterThan(all * 0.97);
  }, 60_000);
});

test('drivers on a racing line notice who walks beside the road, but nobody who is not out', () => {
  const { sim, ids, brain } = city();
  const id = ids.find((each) => isWalker(brain(each)))!;
  Object.assign(brain(id).position, { x: 5000, z: 5000 });
  expect(walkerNear(sim.ecs, 5001, 5001, 3)).toBe(true);
  expect(walkerNear(sim.ecs, 5010, 5001, 3)).toBe(false);
  sim.ecs.requireComponent(id, ActiveComponent).active = false;
  expect(walkerNear(sim.ecs, 5001, 5001, 3)).toBe(false);
});

describe('a rewind brings back the same people', () => {
  test('where they were, going the same way, those put elsewhere since too', () => {
    const { sim, ids, brain, isOut, away, run } = city();
    run(8);
    const at = sim.elapsedTime;
    const was = ids.map((id) => ({ x: brain(id).position.x, z: brain(id).position.z, dir: brain(id).walkDir, seg: brain(id).routeSegKey, crossing: brain(id).crossing, out: isOut(id), near: away(id) < 120 }));
    run(4);
    // Somebody far off is put down elsewhere.
    const far = ids.findIndex((id) => away(id) > 200 && isWalker(brain(id)));
    brain(ids[far]).position.x += 80;
    run(2);
    expect(sim.beginRewind()).toBe(true);
    let walking = 0;
    while (sim.elapsedTime > at) {
      const before = brain(ids[far]).position.x;
      sim.stepRewind(DT, 2.5);
      if (Math.abs(brain(ids[far]).position.x - before) > 0.02) walking++;
    }
    sim.resumeRewind();
    expect(walking).toBeGreaterThan(0);
    let moment = 0;
    ids.forEach((id, i) => {
      const p = brain(id);
      const off = Math.hypot(p.position.x - was[i].x, p.position.z - was[i].z);
      // Put elsewhere in that very moment.
      if (off > 60) return void moment++;
      // Kept five times a second near the player, once a second elsewhere.
      expect(off).toBeLessThan(was[i].near ? 0.8 : 3.5);
      expect(isOut(id)).toBe(was[i].out);
    });
    expect(moment).toBeLessThan(3);
    expect(ids.filter((id, i) => brain(id).routeSegKey === was[i].seg && brain(id).walkDir === was[i].dir && brain(id).crossing === was[i].crossing).length / ids.length).toBeGreaterThan(0.95);
    // And they go on from there.
    run(2);
    expect(ids.filter((id, i) => Math.hypot(brain(id).position.x - was[i].x, brain(id).position.z - was[i].z) > 0.5).length).toBeGreaterThan(50);
  }, 60_000);

  test('a leap runs back to where it began', () => {
    const { sim, ids, brain, away, run } = city();
    run(6);
    const [id] = ids.filter((each) => isWalker(brain(each))).sort((a, b) => away(a) - away(b));
    const at = sim.elapsedTime;
    const ped = brain(id);
    const from = { x: ped.position.x, z: ped.position.z };
    run(0.5);
    ped.diveTimer = ped.diveDuration;
    Object.assign(ped.diveVel, { x: 9, y: 0, z: 0 });
    run(1.5);
    expect(Math.hypot(ped.position.x - from.x, ped.position.z - from.z)).toBeGreaterThan(1);
    expect(sim.beginRewind()).toBe(true);
    let highest = 0;
    while (sim.elapsedTime > at) {
      sim.stepRewind(DT, 2.5);
      highest = Math.max(highest, ped.position.y);
    }
    sim.resumeRewind();
    expect(highest).toBeGreaterThan(0.3);
    expect(ped.diveTimer).toBe(0);
    expect(Math.hypot(ped.position.x - from.x, ped.position.z - from.z)).toBeLessThan(0.8);
  }, 60_000);
});
