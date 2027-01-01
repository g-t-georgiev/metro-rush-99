import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import type { EdgeExit } from '@metro/sim/game/edgeExits';
import { Simulation } from '@metro/sim/sim/Simulation';
import { exitGate, exitGates, wantsThrough } from '../src/game/exitGates';

const DT = 1 / 60;
const { exits: RULES } = STREET_RULES;

describe('the gate on a road out of town', () => {
  // East over the edge at x = 400; the barrier runs along z.
  const exit: EdgeExit = { node: 1, inner: 0, x: 390, z: 0, dirX: 1, dirZ: 0, edgeX: 400, edgeZ: 0, side: 'east', halfWidth: 8, freeway: false };

  test('has two arms over a one-way road, and one over the right half of a road for both ways', () => {
    const wide = exitGate(exit, true, 0, 1);
    expect(wide.arms.map((a) => [a.z, a.alongZ, a.lengthM])).toEqual([[8, -1, 8], [-8, 1, 8]]);
    expect([wide.from, wide.to]).toEqual([-8, 8]);
    // Whoever drives east has the south (+z) on their right.
    const both = exitGate(exit, false, 0, 1);
    expect(both.arms.map((a) => [a.z, a.alongZ])).toEqual([[8, -1]]);
    expect([both.from, both.to]).toEqual([0, 8]);
  });

  test('opens for a car on its way out and until it is through, not for one that comes in or stands aside', () => {
    const gate = exitGate(exit, true, 0, 1);
    const east = -Math.PI / 2;
    const wants = (x: number, z: number, headingRad: number) => wantsThrough(gate, { x, y: 0.6, z, headingRad });
    expect([wants(400 - RULES.openM - 2, 3, east), wants(395 - RULES.openM / 2, 3, east), wants(403, 3, east), wants(412, 3, east)]).toEqual([false, true, true, false]);
    expect([wants(390, 3, -east), wants(390, 12, east)]).toEqual([false, false]);
  });
});

describe('traffic at the edge of the map', () => {
  for (const city of ['midtown', 'chicago']) {
    test(`${city}: drives on out through the gate while the player watches, and nobody waits there`, () => {
      const sim = new Simulation({ level: getLevel(city), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
      sim.leaveEvent();
      const { nodes } = sim.city.roadGraph;
      const { halfExtent, bake } = sim.city;
      const exit = bake.edgeExits.find((e) => exitGates(bake).has(e.node) && Math.hypot(nodes[e.inner].x - e.x, nodes[e.inner].z - e.z) > 60)!;
      const [x, z] = [exit.x - exit.dirX * 30 - exit.dirZ * 14, exit.z - exit.dirZ * 30 + exit.dirX * 14];
      sim.settleAtPose(x, z, Math.atan2(-exit.dirX, -exit.dirZ), undefined, false);
      sim.setBubbleView({ camX: x, camZ: z, fwdX: exit.dirX, fwdZ: exit.dirZ, cosHalfFov: 0.6, fogRangeM: 520 }, 'noon', 1);
      sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
      sim.step(DT);
      // One of them on its way out, 50 m before the edge.
      const [id] = sim.ecs.query(TrafficBrainComponent, RouteFollowerComponent, KinematicBodyComponent).filter((c) => sim.ecs.requireComponent(c, ActiveComponent).active && !sim.ecs.getComponent(c, ParkedCarComponent)?.parked);
      const { body } = sim.ecs.requireComponent(id, KinematicBodyComponent);
      const route = sim.ecs.requireComponent(id, RouteFollowerComponent);
      Object.assign(route, { currentNodeId: exit.inner, targetNodeId: exit.node, prevNodeId: -1 });
      route.goOnTo(-1);
      Object.assign(body.position, { x: exit.edgeX - exit.dirX * 50 - exit.dirZ * 3, z: exit.edgeZ - exit.dirZ * 50 + exit.dirX * 3 });
      body.headingRad = Math.atan2(-exit.dirX, -exit.dirZ);
      let [furthest, stood] = [-50, 0];
      for (let i = 0; i < 40 / DT && furthest < RULES.outM - 10; i++) {
        sim.step(DT);
        const outside = (body.position.x - exit.edgeX) * exit.dirX + (body.position.z - exit.edgeZ) * exit.dirZ;
        // In view it never jumps, and it stays at the height of the road.
        expect(outside - furthest).toBeLessThan(1);
        expect(Math.abs(body.position.y - 0.65)).toBeLessThan(0.6);
        furthest = outside;
        if (Math.hypot(body.velocity.x, body.velocity.z) < 0.5) stood++;
      }
      expect(furthest).toBeGreaterThan(RULES.outM - 12);
      expect(stood * DT).toBeLessThan(3);
      for (let i = 0; i < 10 / DT; i++) sim.step(DT);
      expect(Math.max(Math.abs(body.position.x), Math.abs(body.position.z))).toBeLessThan(halfExtent + 30);
    }, 60_000);
  }
});
