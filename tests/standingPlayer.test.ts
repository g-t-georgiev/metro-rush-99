import { expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { carsTouch } from '@metro/sim/ecs/traffic/wayPast';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { buildEdgeLookup, roadEdgeKey } from '@metro/sim/game/roadNetwork';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
/** How the player's car stands: this share of the way to the lane from the middle, turned by so much. */
const POSES = [[1, 0], [0, 0.3], [0.6, 1.57], [1, 0.5], [0.4, 0]] as const;
const PATIENT_SEC = 50;

interface Driver {
  id: number;
  at: { x: number; z: number };
  dirX: number;
  dirZ: number;
  lane: number;
}

/** A driver at speed on a wide street, `from` 75 m or more before the next junction: the first one from `skip` on. */
function driverToMeet(sim: Simulation, edges: ReturnType<typeof buildEdgeLookup>, skip: number): Driver | null {
  const found: Driver[] = [];
  const { nodes } = sim.city.roadGraph;
  for (const id of sim.ecs.query(TrafficBrainComponent, KinematicBodyComponent, RouteFollowerComponent, ActiveComponent)) {
    if (!sim.ecs.requireComponent(id, ActiveComponent).active || sim.ecs.hasComponent(id, ParkedCarComponent)) continue;
    const { position, velocity } = sim.ecs.requireComponent(id, KinematicBodyComponent).body;
    const route = sim.ecs.requireComponent(id, RouteFollowerComponent);
    const [a, b] = [nodes[route.currentNodeId], nodes[route.targetNodeId]];
    const edge = edges.get(roadEdgeKey(a.id, b.id));
    if (!edge || edge.halfWidth < 6.5 || position.y > 1.2 || (a.y ?? 0) > 0.3 || (b.y ?? 0) > 0.3 || Math.hypot(velocity.x, velocity.z) < 5) continue;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const [dirX, dirZ] = [(b.x - a.x) / len, (b.z - a.z) / len];
    const left = (b.x - position.x) * dirX + (b.z - position.z) * dirZ;
    if (left < 75 || left > 170) continue;
    const on = left - 45;
    found.push({ id, dirX, dirZ, lane: route.laneOffset, at: { x: b.x - dirX * on, z: b.z - dirZ * on } });
  }
  return found.length > 0 ? found[skip % found.length] : null;
}

for (const city of ['midtown', 'chicago']) {
  test(`${city}: drivers get past the player's standing car, wherever it stands, and never push it`, () => {
    const sim = new Simulation({ level: getLevel(city), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.leaveEvent();
    sim.step(DT);
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    const edges = buildEdgeLookup(sim.city.roadGraph.edges ?? []);
    const held: string[] = [];
    const pushed: string[] = [];
    let met = 0;
    for (const [i, [share, turned]] of POSES.entries()) {
      let driver: Driver | null = null;
      for (let step = 0; step < 900 && !driver; step++) {
        driver = driverToMeet(sim, edges, i * 7);
        if (!driver) sim.step(DT);
      }
      if (!driver) continue;
      met++;
      const { id, at, dirX, dirZ, lane } = driver;
      sim.settleAtPose(at.x - dirZ * lane * share, at.z + dirX * lane * share, Math.atan2(-dirX, -dirZ) + turned, undefined, false);
      const { body } = sim.ecs.requireComponent(id, KinematicBodyComponent);
      const me = sim.vehicle;
      const past = (): number => (body.position.x - me.position.x) * dirX + (body.position.z - me.position.z) * dirZ;
      let sec = 0;
      for (; sec < PATIENT_SEC && past() < 8 && Math.hypot(body.position.x - me.position.x, body.position.z - me.position.z) < 90; sec += DT) {
        const before = { x: me.position.x, z: me.position.z };
        sim.step(DT);
        const box = { x: body.position.x, y: body.position.y, z: body.position.z, headingRad: body.headingRad, halfWidth: body.halfWidth ?? 1, halfLength: body.halfLength ?? 2.2 };
        const mine = { x: me.position.x, y: me.position.y, z: me.position.z, headingRad: Math.atan2(-dirX, -dirZ) + turned, halfWidth: me.config.halfWidth, halfLength: me.config.halfLength };
        if (sec > 1 && Math.hypot(me.position.x - before.x, me.position.z - before.z) > 0.01 && carsTouch(box, mine, 0.1)) pushed.push(`#${id} at ${at.x.toFixed(0)},${at.z.toFixed(0)}`);
      }
      if (sec >= PATIENT_SEC) held.push(`#${id} at ${at.x.toFixed(0)},${at.z.toFixed(0)}`);
    }
    expect(met).toBeGreaterThan(3);
    expect(held).toEqual([]);
    expect([...new Set(pushed)]).toEqual([]);
  }, 60_000);
}
