import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import { type EdgeExit, exitHeightAt } from '@metro/sim/game/edgeExits';
import { Simulation } from '@metro/sim/sim/Simulation';
import { exitGate, exitGates, wantsThrough } from '../src/game/exitGates';

const DT = 1 / 60;
const { exits: RULES } = STREET_RULES;

describe('the gate on a road out of town', () => {
  // East over the edge at x = 400; the barrier runs along z.
  const exit: EdgeExit = { node: 1, inner: 0, x: 390, z: 0, dirX: 1, dirZ: 0, edgeX: 400, edgeZ: 0, side: 'east', halfWidth: 8, freeway: false };

  test('has two arms that meet over the middle of the road', () => {
    const wide = exitGate(exit, 0, 1);
    expect(wide.arms.map((a) => [a.z, a.alongZ, a.lengthM])).toEqual([[8, -1, 8], [-8, 1, 8]]);
    expect([wide.from, wide.to]).toEqual([-8, 8]);
  });

  test('opens for a car on its way out and until it is through, not for one that comes in or stands aside', () => {
    const gate = exitGate(exit, 0, 1);
    const east = -Math.PI / 2;
    const wants = (x: number, z: number, headingRad: number) => wantsThrough(gate, { x, y: 0.6, z, headingRad });
    expect([wants(400 - RULES.openM - 2, 3, east), wants(395 - RULES.openM / 2, 3, east), wants(403, 3, east), wants(412, 3, east)]).toEqual([false, true, true, false]);
    expect([wants(390, 3, -east), wants(390, 12, east)]).toEqual([false, false]);
  });
});

/** A car on its way out by `exit`, `fromM` before the edge, with the player watching from (behindM, asideM) of it: how far out it gets and how long it stands. */
function driveOut(city: string, pick: (sim: Simulation) => EdgeExit, { fromM, behindM, asideM }: { fromM: number; behindM: number; asideM: number }) {
  const sim = new Simulation({ level: getLevel(city), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.leaveEvent();
  const exit = pick(sim);
  const { dirX, dirZ } = exit;
  const roadY = (exit as { y?: number }).y ?? 0;
  const { down = 0 } = exit as { down?: number };
  const outM = roadY > 0 ? RULES.raisedOutM : RULES.outM;
  const yaw = Math.atan2(-dirX, -dirZ);
  const [x, z] = [exit.edgeX - dirX * behindM - dirZ * asideM, exit.edgeZ - dirZ * behindM + dirX * asideM];
  sim.settleAtPose(x, z, yaw, roadY || undefined, false);
  sim.setBubbleView({ camX: x, camZ: z, fwdX: dirX, fwdZ: dirZ, cosHalfFov: 0.6, fogRangeM: 520 }, 'noon', 1);
  sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
  sim.step(DT);
  const [id] = sim.ecs.query(TrafficBrainComponent, RouteFollowerComponent, KinematicBodyComponent).filter((c) => sim.ecs.requireComponent(c, ActiveComponent).active && !sim.ecs.getComponent(c, ParkedCarComponent)?.parked);
  const { body } = sim.ecs.requireComponent(id, KinematicBodyComponent);
  const route = sim.ecs.requireComponent(id, RouteFollowerComponent);
  Object.assign(route, { currentNodeId: exit.inner, targetNodeId: exit.node, prevNodeId: -1 });
  route.goOnTo(-1);
  Object.assign(body.position, { x: exit.edgeX - dirX * fromM - dirZ * 3, y: roadY + 0.65, z: exit.edgeZ - dirZ * fromM + dirX * 3 });
  body.headingRad = yaw;
  let [furthest, stood] = [-fromM, 0];
  for (let i = 0; i < 40 / DT && furthest < outM - 10; i++) {
    sim.step(DT);
    const outside = (body.position.x - exit.edgeX) * dirX + (body.position.z - exit.edgeZ) * dirZ;
    // In view it never jumps, and it stays at the height of the road.
    expect(Math.abs(outside - furthest)).toBeLessThan(1);
    expect(Math.abs(body.position.y - 0.65 - exitHeightAt({ y: roadY, down }, outside))).toBeLessThan(0.6);
    furthest = outside;
    if (Math.hypot(body.velocity.x, body.velocity.z) < 0.5) stood++;
  }
  expect(furthest).toBeGreaterThan(outM - 12);
  expect(stood * DT).toBeLessThan(3);
  // Out there it goes, back into town.
  for (let i = 0; i < 10 / DT; i++) sim.step(DT);
  expect(Math.max(Math.abs(body.position.x), Math.abs(body.position.z))).toBeLessThan(sim.city.halfExtent + 30);
}

describe('traffic at the edge of the map', () => {
  for (const city of ['midtown', 'chicago']) {
    test(`${city}: drives on out through the gate while the player watches, and nobody waits there`, () => {
      const pick = ({ city: { bake, roadGraph: { nodes } } }: Simulation) => bake.edgeExits.find((e) => exitGates(bake).has(e.node) && Math.hypot(nodes[e.inner].x - e.x, nodes[e.inner].z - e.z) > 60)!;
      driveOut(city, pick, { fromM: 50, behindM: 40, asideM: 14 });
    }, 60_000);
  }

  test('the same on a raised road, at its height', () => {
    const level = ['midtown', 'chicago'].find((c) => new Simulation({ level: getLevel(c), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' }).city.bake.elevatedEdgeExits.some((e) => e.y > 3))!;
    driveOut(level, ({ city: { bake } }) => bake.elevatedEdgeExits.find((e) => e.y > 3 && exitGates(bake).has(e.node))!, { fromM: 20, behindM: 45, asideM: -3 });
  }, 60_000);

  test('and on a low one, which comes down to the ground outside', () => {
    driveOut('chicago', ({ city: { bake } }) => bake.elevatedEdgeExits.find((e) => e.y > 3 && e.down > 0 && exitGates(bake).has(e.node))!, { fromM: 8, behindM: 20, asideM: 0 });
  }, 60_000);
});
