import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, RouteFollowerComponent } from '@metro/sim/ecs/components';
import { AgentImpactEvent } from '@metro/sim/ecs/events';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { laneFor } from '@metro/sim/game/lanes';
import { patrolWays } from '@metro/sim/game/oneWay';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
/** Half the width of a street with room to go round a car at any time, m. */
const WIDE_M = 8;

/** The player's car left standing in the lane of a street at least so wide (half of it, m), turned by `turnRad`, and a cop on patrol who comes up behind it. */
function comeUpBehind(level: string, halfWidth: number, nth: number, turnRad = 0) {
  const sim = new Simulation({ level: getLevel(level), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.leaveEvent();
  const { nodes, edges = [] } = sim.city.roadGraph;
  const streets = edges.flatMap((edge) => {
    const [from, to] = [nodes[edge.a], nodes[edge.b]];
    const len = Math.hypot(to.x - from.x, to.z - from.z);
    const fits = Math.abs(edge.halfWidth - halfWidth) < 0.1 && len > 120 && (from.y ?? 0) < 0.1 && (to.y ?? 0) < 0.1 && patrolWays(from).includes(to.id);
    return fits ? [{ edge, from, to, ux: (to.x - from.x) / len, uz: (to.z - from.z) / len }] : [];
  });
  const { edge, from, to, ux, uz } = streets[nth];
  const { ecs } = sim;
  const cop = ecs.query(PoliceBrainComponent, KinematicBodyComponent, ActiveComponent)[0];
  const lane = laneFor(edge, cop, 0);
  const spot = (m: number) => ({ x: from.x + ux * m - uz * lane, z: from.z + uz * m + ux * lane });
  const yaw = Math.atan2(-ux, -uz);
  const at = spot(65);
  sim.settleAtPose(at.x, at.z, yaw + turnRad, undefined, false);
  const brain = ecs.requireComponent(cop, PoliceBrainComponent);
  const kin = ecs.requireComponent(cop, KinematicBodyComponent);
  Object.assign(brain, { standby: false, standbySec: 999, offRoute: false });
  Object.assign(kin.body.position, spot(20));
  kin.body.headingRad = yaw;
  kin.capturePrev();
  Object.assign(ecs.requireComponent(cop, RouteFollowerComponent), { currentNodeId: from.id, targetNodeId: to.id, nextNodeId: -1, prevNodeId: -1 });
  const start = { ...sim.vehicle.position };
  const past = () => (kin.body.position.x - sim.vehicle.position.x) * ux + (kin.body.position.z - sim.vehicle.position.z) * uz;
  let touched = false;
  let sec = 0;
  for (; sec < 60 && past() < 6; sec += DT) {
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    sim.step(DT);
    touched ||= ecs.events.read(AgentImpactEvent).some((e) => e.entity === cop);
  }
  return { sec, touched, pushedM: Math.hypot(sim.vehicle.position.x - start.x, sim.vehicle.position.z - start.z), brain };
}

describe('a cop on patrol and the player standing in the street', () => {
  for (const [level, halfWidth, nth, turnRad] of [['chicago', 8, 0, 0], ['chicago', 5, 1, 0], ['midtown', 8, 2, 0.5], ['midtown', 5, 0, 0]] as const) {
    test(`${level}, a street ${halfWidth * 2} m wide${turnRad ? ', the car at an angle' : ''}: stops behind it${WIDE_M <= halfWidth ? ', then goes round it' : ''}`, () => {
      const { sec, touched, pushedM, brain } = comeUpBehind(level, halfWidth, nth, turnRad);
      expect(touched).toBe(false);
      expect(pushedM).toBeLessThan(0.3);
      // On a narrow street it has to wait until nobody comes the other way, which can take longer.
      if (halfWidth >= WIDE_M) expect(sec).toBeLessThan(60);
      expect(brain.chasing).toBe(false);
    }, 30_000);
  }
});
