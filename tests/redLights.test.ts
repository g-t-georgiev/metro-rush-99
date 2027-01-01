import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { approachOf, type Approach } from '@metro/sim/game/junctions';
import { lightSpeedLimit } from '@metro/sim/game/stopAtLight';
import { isSignalized, SIGNAL_CYCLE_SEC, signalLight, signalSpeedLimit } from '@metro/sim/game/trafficRules';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
/** Past the stop line by this much, a car has driven in, m. */
const IN_M = 3;
/** The light may have just turned: a car too close to stop on amber drives on. */
const JUST_TURNED_SEC = 1.5;
/** Faster by this much from one step to the next, a car was hit from behind: it did not drive in by itself, m/s. */
const SHOVED_MS = 2;
const SHOVED_SEC = 3;

const start = (city: string) => new Simulation({ level: getLevel(city), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
/** How far the car is from the stop line, and how far beside the way in. */
const toLine = ({ node, dirX, dirZ, stopM }: Approach, x: number, z: number) => ({ m: (node.x - x) * dirX + (node.z - z) * dirZ - stopM, aside: Math.abs((node.z - z) * dirX - (node.x - x) * dirZ) });

/** Drives on for `sec` with the player standing somewhere else every 20 s, and counts who drives in at a light, and who on red. */
function watch(city: string, sec: number): Record<'cop' | 'car', { crossed: number; onRed: string[] }> {
  const sim = start(city);
  const { ecs } = sim;
  const { nodes } = sim.city.roadGraph;
  const lit = nodes.filter((n) => isSignalized(n) && (n.y ?? 0) < 1 && Math.hypot(n.x, n.z) < 1000);
  const seen = { cop: { crossed: 0, onRed: [] as string[] }, car: { crossed: 0, onRed: [] as string[] } };
  const coming = new Map<number, { way: Approach; m: number }>();
  const paces = new Map<number, number>();
  const shovedAt = new Map<number, number>();
  for (let step = 0; step < sec * 60; step++) {
    if (step % 1200 === 0) {
      const at = lit[((step / 1200) * 37) % lit.length];
      sim.vehicle.reset(at.x + 14, 0.8, at.z + 14, 0);
    }
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    sim.step(DT);
    for (const id of ecs.query(RouteFollowerComponent, KinematicBodyComponent, ActiveComponent)) {
      const cop = ecs.getComponent(id, PoliceBrainComponent);
      if ((!cop && !ecs.hasComponent(id, TrafficBrainComponent)) || !ecs.requireComponent(id, ActiveComponent).active || cop?.chasing || cop?.roadblock || cop?.standby || cop?.wrecked) {
        coming.delete(id);
        continue;
      }
      const { position, velocity } = ecs.requireComponent(id, KinematicBodyComponent).body;
      const { x, z } = position;
      const pace = Math.hypot(velocity.x, velocity.z);
      if (pace - (paces.get(id) ?? pace) > SHOVED_MS) shovedAt.set(id, step);
      paces.set(id, pace);
      if (step - (shovedAt.get(id) ?? -Infinity) < SHOVED_SEC * 60) {
        coming.delete(id);
        continue;
      }
      const was = coming.get(id);
      if (was) {
        const { m, aside } = toLine(was.way, x, z);
        if (aside < 14 && m <= 30 && was.m - m < 2) {
          was.m = m;
          if (m > -IN_M) continue;
          const by = cop ? seen.cop : seen.car;
          by.crossed++;
          const light = (t: number) => signalLight(was.way.node, was.way.from, t);
          if (light(sim.elapsedTime) === 'red' && light(sim.elapsedTime - JUST_TURNED_SEC) === 'red') by.onRed.push(`(${Math.round(x)}, ${Math.round(z)}) after ${Math.round(step / 60)} s`);
        }
        coming.delete(id);
        continue;
      }
      const { currentNodeId, targetNodeId } = ecs.requireComponent(id, RouteFollowerComponent);
      const way = approachOf(sim.city.roadGraph, currentNodeId, targetNodeId);
      // Round a bend the distance to the line is not a straight one: only where the road leads straight in.
      if (!way || way.beyondM > 0 || way.stopM === Infinity || !isSignalized(way.node)) continue;
      const { m, aside } = toLine(way, x, z);
      if (m > 0 && m < 25 && aside < 14) coming.set(id, { way, m });
    }
  }
  return seen;
}

describe('red lights', () => {
  test.each(['midtown', 'chicago'])('%s: cops on patrol stop at them, and so does traffic', (city) => {
    const { cop, car } = watch(city, 150);
    expect(cop.crossed).toBeGreaterThan(30);
    expect(cop.onRed).toEqual([]);
    expect(car.crossed).toBeGreaterThan(200);
    expect(car.onRed.length).toBeLessThanOrEqual(1);
  }, 60_000);

  test('a car that rolls to its stop a little over the line still waits; one that has driven in clears the junction', () => {
    const limit = (toLineM: number, speedMs: number, light: 'red' | 'amber' | 'green' = 'red') => signalSpeedLimit(light, 18 + toLineM, 14, 18, speedMs);
    expect(limit(-1.5, 1.2)).toBe(0);
    expect(limit(-3.5, 0)).toBe(0);
    expect(limit(-1.5, 0, 'green')).toBe(14);
    expect(limit(-1.5, 7)).toBe(14);
    expect(limit(-6, 0)).toBe(14);
  });

  test('a cop back from a chase, on no route yet, sees the light of the road it is on', () => {
    const { city } = start('midtown');
    const { roadGraph } = city;
    let looked = 0;
    for (const e of roadGraph.edges!) {
      const [a, b] = [roadGraph.nodes[e.a], roadGraph.nodes[e.b]];
      const way = approachOf(roadGraph, a.id, b.id);
      if (looked === 20 || !way || way.node !== b || way.stopM === Infinity || !isSignalized(b) || (a.y ?? 0) + (b.y ?? 0) > 0 || Math.hypot(a.x - b.x, a.z - b.z) < 60) continue;
      looked++;
      const back = way.stopM + 6;
      const at = { x: b.x - way.dirX * back, y: 0.6, z: b.z - way.dirZ * back };
      const when = (light: string) => Array.from({ length: SIGNAL_CYCLE_SEC }, (_, t) => t).find((t) => signalLight(b, way.from, t) === light)!;
      const heading = Math.atan2(-way.dirX, -way.dirZ);
      expect(lightSpeedLimit(roadGraph, at, 0, heading, 12, 20, when('red'))).toBeLessThan(6);
      expect(lightSpeedLimit(roadGraph, at, 0, heading, 12, 20, when('green'))).toBe(20);
    }
    expect(looked).toBe(20);
  });
});
