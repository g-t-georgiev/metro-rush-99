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

/** The player's car left standing in the lane of a street so wide (half of it, m), turned by `turnRad`, or `beforeLightM` before the middle of a junction with lights, and a cop on patrol who comes up behind it. */
function comeUpBehind(level: string, halfWidth: number, nth: number, turnRad = 0, beforeLightM = 0, toCurb: { playerMs: number } | null = null) {
  const sim = new Simulation({ level: getLevel(level), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.leaveEvent();
  const { nodes, edges = [] } = sim.city.roadGraph;
  const streets = edges.flatMap((edge) => {
    const [from, to] = [nodes[edge.a], nodes[edge.b]];
    const len = Math.hypot(to.x - from.x, to.z - from.z);
    const fits = Math.abs(edge.halfWidth - halfWidth) < 0.1 && len > 120 && (from.y ?? 0) < 0.1 && (to.y ?? 0) < 0.1 && patrolWays(from).includes(to.id) && (beforeLightM === 0 || !!to.signals);
    return fits ? [{ edge, from, to, len, ux: (to.x - from.x) / len, uz: (to.z - from.z) / len }] : [];
  });
  const { edge, from, to, len, ux, uz } = streets[nth];
  const { ecs } = sim;
  const cop = ecs.query(PoliceBrainComponent, KinematicBodyComponent, ActiveComponent)[0];
  const lane = laneFor(edge, cop, 0);
  const spot = (m: number) => ({ x: from.x + ux * m - uz * lane, z: from.z + uz * m + ux * lane });
  const yaw = Math.atan2(-ux, -uz);
  const standsM = beforeLightM > 0 ? len - beforeLightM : 65;
  const at = spot(standsM);
  sim.settleAtPose(at.x, at.z, yaw + turnRad, undefined, false);
  const brain = ecs.requireComponent(cop, PoliceBrainComponent);
  const kin = ecs.requireComponent(cop, KinematicBodyComponent);
  Object.assign(brain, { standby: false, standbySec: 999, offRoute: false });
  Object.assign(kin.body.position, spot(standsM - 45));
  kin.body.headingRad = yaw;
  kin.capturePrev();
  Object.assign(ecs.requireComponent(cop, RouteFollowerComponent), { currentNodeId: from.id, targetNodeId: to.id, nextNodeId: -1, prevNodeId: -1 });
  if (toCurb) {
    // On its way to a place at the curb past the player's car, which stands or rolls along.
    const aside = edge.halfWidth - 1.25 - lane;
    const place = spot(standsM + 25);
    Object.assign(brain, { standby: true, standbyX: place.x - uz * aside, standbyZ: place.z + ux * aside, standbySec: 5 });
    kin.body.velocity.x = ux * 11;
    kin.body.velocity.z = uz * 11;
  }
  const start = { ...sim.vehicle.position };
  const past = () => (kin.body.position.x - sim.vehicle.position.x) * ux + (kin.body.position.z - sim.vehicle.position.z) * uz;
  let touched = false;
  let sec = 0;
  for (; sec < 60 && past() < 6; sec += DT) {
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: !toCurb?.playerMs });
    if (toCurb?.playerMs) Object.assign(sim.vehicle.velocity, { x: ux * toCurb.playerMs, z: uz * toCurb.playerMs });
    if (toCurb && sec > 9) break;
    sim.step(DT);
    touched ||= ecs.events.read(AgentImpactEvent).some((e) => e.entity === cop);
  }
  return { sec, touched, pushedM: Math.hypot(sim.vehicle.position.x - start.x, sim.vehicle.position.z - start.z), brain };
}

describe('a cop on patrol and the player standing in the street', () => {
  for (const [level, nth] of [['midtown', 0], ['midtown', 1], ['chicago', 0], ['chicago', 1]] as const) {
    test(`${level} ${nth}: gets past the player's car that stands over the stop line, too`, () => {
      const { sec, touched, pushedM } = comeUpBehind(level, WIDE_M, nth, 0, 11);
      expect(touched).toBe(false);
      expect(pushedM).toBeLessThan(0.3);
      expect(sec).toBeLessThan(60);
    }, 30_000);
  }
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

  for (const playerMs of [0, 1.8, 4]) {
    test(`on its way to the curb it brakes for the player's car, too, which ${playerMs ? `rolls at ${playerMs} m/s` : 'stands'}`, () => {
      for (const nth of [0, 1, 2]) expect(comeUpBehind('midtown', WIDE_M, nth, 0, 0, { playerMs }).touched).toBe(false);
    }, 30_000);
  }
});
