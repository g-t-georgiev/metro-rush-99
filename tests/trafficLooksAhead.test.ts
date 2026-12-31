import { expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { buildEdgeLookup, roadEdgeKey } from '@metro/sim/game/roadNetwork';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
const MEETINGS = 8;
/** This far ahead of the driver the player's car appears, and nobody else is near, m. */
const AHEAD_M = 50;
const ALONE_M = 28;

/** A driver at speed on a wide, level street with the next junction far off, and nobody about where the player will stand. */
function driverToMeet(sim: Simulation, edges: ReturnType<typeof buildEdgeLookup>, met: ReadonlySet<number>) {
  const { nodes } = sim.city.roadGraph;
  const drivers = sim.ecs.query(TrafficBrainComponent, KinematicBodyComponent, RouteFollowerComponent, ActiveComponent)
    .filter((id) => sim.ecs.requireComponent(id, ActiveComponent).active && !sim.ecs.hasComponent(id, ParkedCarComponent))
    .map((id) => ({ id, body: sim.ecs.requireComponent(id, KinematicBodyComponent).body, route: sim.ecs.requireComponent(id, RouteFollowerComponent) }));
  for (const { id, body, route } of drivers) {
    const [a, b] = [nodes[route.currentNodeId], nodes[route.targetNodeId]];
    const edge = edges.get(roadEdgeKey(a.id, b.id));
    const { x, z } = body.position;
    if (met.has(id) || !edge || edge.halfWidth < 6.5 || (a.y ?? 0) > 0.3 || (b.y ?? 0) > 0.3 || Math.hypot(body.velocity.x, body.velocity.z) < 8) continue;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const [dirX, dirZ] = [(b.x - a.x) / len, (b.z - a.z) / len];
    const leftM = (b.x - x) * dirX + (b.z - z) * dirZ;
    if (leftM < AHEAD_M + 50) continue;
    const at = { x: b.x - dirX * (leftM - AHEAD_M) - dirZ * route.laneOffset, z: b.z - dirZ * (leftM - AHEAD_M) + dirX * route.laneOffset };
    if (drivers.some((o) => o.id !== id && Math.hypot(o.body.position.x - at.x, o.body.position.z - at.z) < ALONE_M)) continue;
    return { id, body, route, at, dirX, dirZ };
  }
  return null;
}

for (const city of ['midtown', 'chicago']) {
  test(`${city}: drivers who see the player's standing car in time go round it without stopping, and come back to their lane`, () => {
    const sim = new Simulation({ level: getLevel(city), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.police.enabled = false;
    sim.leaveEvent();
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    const edges = buildEdgeLookup(sim.city.roadGraph.edges ?? []);
    const met = new Set<number>();
    let stopped = 0;
    for (let step = 0; step < 60 * 60 && met.size < MEETINGS; step++) {
      sim.step(DT);
      const driver = step > 60 ? driverToMeet(sim, edges, met) : null;
      if (!driver) continue;
      const { id, body, route, at, dirX, dirZ } = driver;
      met.add(id);
      // One that is just changing lanes comes back to the new one.
      const laneM = route.laneOffset;
      sim.settleAtPose(at.x, at.z, Math.atan2(-dirX, -dirZ), undefined, false);
      const pastM = (): number => (body.position.x - at.x) * dirX + (body.position.z - at.z) * dirZ;
      let slowestMs = Infinity;
      for (let sec = 0; sec < 30 && pastM() < 25; sec += DT) {
        sim.step(DT);
        if (pastM() < 8) slowestMs = Math.min(slowestMs, Math.hypot(body.velocity.x, body.velocity.z));
      }
      if (slowestMs < 1) stopped++;
      else expect(Math.abs((body.position.x - at.x) * -dirZ + (body.position.z - at.z) * dirX - (route.laneOffset - laneM))).toBeLessThan(2);
    }
    expect(met.size).toBe(MEETINGS);
    // Without looking ahead most of them do. Now and then somebody comes the other way.
    expect(stopped).toBeLessThan(3);
  }, 60_000);
}
