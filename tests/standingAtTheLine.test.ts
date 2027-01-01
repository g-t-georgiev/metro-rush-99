import { expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { buildEdgeLookup, roadEdgeKey } from '@metro/sim/game/roadNetwork';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
/** The player's car stands so far before the middle of the junction, m: about at the stop line, or well over it. */
const STANDS_M = { 'at the stop line': 17, 'over the stop line': 11 } as const;
const PATIENT_SEC = 100;
/** Which lane the driver and the player are in: one of two on a one-way street, or the only one of a two-way street. */
type Lane = 'left' | 'right' | 'two-way';

interface Driver {
  id: number;
  node: number;
  at: { x: number; z: number };
  dirX: number;
  dirZ: number;
}

/** A driver 45 to 80 m before a light, at a place that is not `used` yet, with nobody there or on the way. */
function driverToMeet(sim: Simulation, edges: ReturnType<typeof buildEdgeLookup>, lane: Lane, standsM: number, used: ReadonlySet<number>): Driver | null {
  const { nodes } = sim.city.roadGraph;
  const cars = sim.ecs.query(KinematicBodyComponent, ActiveComponent).filter((id) => sim.ecs.requireComponent(id, ActiveComponent).active);
  for (const id of cars) {
    if (!sim.ecs.hasComponent(id, TrafficBrainComponent) || !sim.ecs.hasComponent(id, RouteFollowerComponent) || sim.ecs.hasComponent(id, ParkedCarComponent)) continue;
    const { position, velocity } = sim.ecs.requireComponent(id, KinematicBodyComponent).body;
    const route = sim.ecs.requireComponent(id, RouteFollowerComponent);
    const [a, b] = [nodes[route.currentNodeId], nodes[route.targetNodeId]];
    const edge = edges.get(roadEdgeKey(a.id, b.id));
    if (!edge || !b.signals || used.has(b.id) || edge.halfWidth < 6.5 || position.y > 1.2 || (a.y ?? 0) > 0.3 || (b.y ?? 0) > 0.3 || Math.hypot(velocity.x, velocity.z) < 4) continue;
    if (lane === 'two-way' ? edge.oneWay : !edge.oneWay || (lane === 'left') !== route.laneOffset < 0) continue;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const [dirX, dirZ] = [(b.x - a.x) / len, (b.z - a.z) / len];
    const left = (b.x - position.x) * dirX + (b.z - position.z) * dirZ;
    if (len < 60 || left < 45 || left > 80) continue;
    const at = { x: b.x - dirX * standsM - dirZ * route.laneOffset, z: b.z - dirZ * standsM + dirX * route.laneOffset };
    if (cars.some((o) => { const p = sim.ecs.requireComponent(o, KinematicBodyComponent).body.position; return Math.hypot(p.x - at.x, p.z - at.z) < 9; })) continue;
    // The next one to get there: whoever is behind others in the lane waits for each of them first.
    const isBetween = ({ x, z }: { x: number; z: number }): boolean => {
      const toGo = (b.x - x) * dirX + (b.z - z) * dirZ;
      return toGo < left - 1 && toGo > standsM && Math.abs((z - at.z) * dirX - (x - at.x) * dirZ) < 2;
    };
    if (cars.some((o) => isBetween(sim.ecs.requireComponent(o, KinematicBodyComponent).body.position))) continue;
    return { id, node: b.id, at, dirX, dirZ };
  }
  return null;
}

for (const city of ['midtown', 'chicago']) {
  for (const lane of ['left', 'right', 'two-way'] as const) for (const [where, standsM] of Object.entries(STANDS_M)) {
    test(`${city}, ${lane}: drivers get past the player's car that stands ${where}, and nobody pushes it`, () => {
      const sim = new Simulation({ level: getLevel(city), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
      sim.leaveEvent();
      sim.step(DT);
      sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
      const edges = buildEdgeLookup(sim.city.roadGraph.edges ?? []);
      const used = new Set<number>();
      const wrong: string[] = [];
      for (let n = 0; n < 4; n++) {
        let driver: Driver | null = null;
        for (let step = 0; step < 7200 && !driver; step++) {
          driver = driverToMeet(sim, edges, lane, standsM, used);
          if (!driver) sim.step(DT);
        }
        if (!driver) break;
        const { id, node, at, dirX, dirZ } = driver;
        used.add(node);
        sim.settleAtPose(at.x, at.z, Math.atan2(-dirX, -dirZ), undefined, false);
        sim.step(DT);
        const { x, z } = sim.vehicle.position;
        const { position } = sim.ecs.requireComponent(id, KinematicBodyComponent).body;
        const past = (): number => (position.x - at.x) * dirX + (position.z - at.z) * dirZ;
        let sec = 0;
        for (; sec < PATIENT_SEC && past() < 5 && Math.hypot(position.x - at.x, position.z - at.z) < 110; sec += DT) sim.step(DT);
        const pushedM = Math.hypot(sim.vehicle.position.x - x, sim.vehicle.position.z - z);
        if (sec >= PATIENT_SEC || pushedM > 0.03) wrong.push(`#${id} at ${at.x.toFixed(0)},${at.z.toFixed(0)}: ${sec.toFixed(0)} s, pushed ${pushedM.toFixed(2)} m`);
      }
      expect(used.size).toBe(4);
      expect(wrong).toEqual([]);
    }, 60_000);
  }
}
