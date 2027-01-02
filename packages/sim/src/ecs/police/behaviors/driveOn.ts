import type { AgentPhysicsBody } from '../../../engine/physics';
import { flatLength } from '../../../engine/math';
import type { CitySim } from '../../../game/citySim';
import { laneToJoin } from '../../../game/lanes';
import { patrolWays } from '../../../game/oneWay';
import { lightSpeedLimit } from '../../../game/stopAtLight';
import { DEFAULT_RIDE_M, drawbridgeSpeedLimit } from '../../aiSystems';
import type { PoliceDriving } from '../policeDriving';
import type { PoliceState } from '../policeState';
import type { CopTurn, PoliceBehavior } from './behavior';

/** Times its pace on patrol. */
const PACE = 1.45;
/** This near the place it is there, m. */
const THERE_M = 14;

/** One who gave up drives on to the last place it was looking, lights off, before it goes back on patrol. */
export class DriveOn implements PoliceBehavior {
  public readonly name = 'drive-on';
  constructor(private readonly state: PoliceState, private readonly driving: PoliceDriving) {}

  public drive({ city, brain: p, kin, body, steer, cornerAccel, dt, elapsedTime }: CopTurn): boolean {
    const { state: s } = this;
    p.searchTimer = Math.max(0, p.searchTimer - dt);
    if (flatLength(p.lastKnownX - body.position.x, p.lastKnownZ - body.position.z) < THERE_M || p.searchTimer <= 0) {
      p.searchTimer = 0;
      p.offRoute = true;
      return false;
    }
    const rules = s.rules['off-duty'];
    const wp = this.driving.chaseWaypoint(city, p, kin, p.lastKnownX, p.lastKnownY, p.lastKnownZ, dt, rules);
    const cruise = s.tuning.patrol.speedMs * PACE;
    const light = rules.stopsAtRed ? lightSpeedLimit(city.roadGraph, body.position, body.position.y - DEFAULT_RIDE_M, body.headingRad, flatLength(body.velocity.x, body.velocity.z), cruise, elapsedTime) : cruise;
    const limit = Math.min(light, rules.stopsForDrawbridge ? bridgeLimit(city, body, cruise, elapsedTime) : cruise);
    steer.seek(wp.x, wp.z, Math.min(limit, this.driving.limitMs), 3.2, cornerAccel);
    return true;
  }
}

/** The highest speed the drawbridge allows a cop that follows no route, by the road it is on and the way it faces. */
function bridgeLimit(city: CitySim, { position, headingRad }: Readonly<AgentPhysicsBody>, cruise: number, elapsedTime: number): number {
  const road = laneToJoin(city.roadGraph, position.x, position.y - DEFAULT_RIDE_M, position.z, headingRad, patrolWays);
  if (!road) return cruise;
  const { nodes } = city.roadGraph;
  return drawbridgeSpeedLimit(city, nodes[road.from], nodes[road.to], position.x, cruise, elapsedTime) ?? cruise;
}
