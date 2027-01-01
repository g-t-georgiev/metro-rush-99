import { flatLength } from '../../engine/math';
import type { AgentPhysicsBody, RaycastVehicle } from '../../engine/physics';
import type { CityRoadNode } from '../../game/cityBake';
import { DEFAULT_TRAFFIC_PROFILE } from '../../game/content/trafficProfiles';
import type { CityRoadEdge } from '../../game/roadNetwork';
import { type CarFootprint, followSpeedLimit, type SignalLight, type TrafficObstacle, waitsItsTurn } from '../../game/trafficRules';
import { vehicleHeading } from '../../sim/aiDriver';
import { minTurnRadiusFor } from '../agentSystems';
import type { KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '../components';
import { BACK_ROOM_M, type DriverOnRoad, drivesInto, freeBehind, leftsOf, notPast, PASS_AIM_M, planPass, rightsOf, roadFree, swingSpeed } from '../traffic/wayPast';

const { swerve: SWERVE, gap: GAP } = DEFAULT_TRAFFIC_PROFILE;
/** Slower than this, m/s, the player stands. */
const STANDS_MS = 1.5;
/** On its way round it has come to a stop, m/s. */
const STOPPED_MS = 0.3;
/** Cars further apart in height than this are not on the same road, m. */
const LEVEL_M = 1.5;
/** Half the width of what is in its lane, m. */
const LANE_HALF_M = 2;
/** On a narrower road, half its width in m, nobody goes round anybody. */
const NARROW_M = 4;
/** Cars that stand this near matter to one that goes round another, m. */
const NEAR_M = 30;
/** Whatever it steers for, it looks this far ahead of itself for the player's standing car, m. */
const NOSE_M = 2.4;

/** The road a patrol drives, as `PolicePatrolSystem` has worked it out for this step. */
export interface PatrolRoad {
  from: Readonly<CityRoadNode>;
  to: Readonly<CityRoadNode>;
  edge: CityRoadEdge | undefined;
  ux: number;
  uz: number;
  lane: number;
  light: SignalLight;
  /** Whether it is still green once a car that sets off now is at the line. */
  staysGreen: boolean;
  /** To the stop line, and to the middle of the junction, m. */
  toStopM: number;
  toJunctionM: number;
}

/**
 * Patrolling cops and the player's car: they queue behind it as behind any
 * other, and go round one that is left standing by the rules of ordinary
 * drivers (`traffic/wayPast.ts`, numbers in the traffic profile).
 */
export class PatrolPass {
  private readonly car: TrafficObstacle & CarFootprint = { x: 0, y: 0, z: 0, headingRad: 0, speedMs: 0, halfWidth: 1, halfLength: 2.2 };

  /** Where the player's car is, once a step. */
  public begin(player: Readonly<RaycastVehicle>): void {
    const { position: { x, y, z }, velocity, config } = player;
    Object.assign(this.car, { x, y, z, headingRad: vehicleHeading(player as RaycastVehicle), speedMs: flatLength(velocity.x, velocity.z), halfWidth: config.halfWidth, halfLength: config.halfLength });
  }

  /** How fast a cop may go behind the player's car. */
  public followMs(self: Readonly<TrafficObstacle>, cruiseMs: number): number {
    return followSpeedLimit(self, [this.car], cruiseMs, GAP);
  }

  /** How far right of the road's middle it goes round the player's standing car, m; null while it keeps to its lane. */
  public wayRound(p: PoliceBrainComponent, kin: KinematicBodyComponent, road: Readonly<PatrolRoad>, others: readonly TrafficObstacle[], self: Readonly<TrafficObstacle>, dt: number): number | null {
    const { car } = this;
    const { ux, uz } = road;
    const me = this.driver(kin.body, road);
    if ((car.speedMs ?? 0) >= STANDS_MS || road.edge === undefined || road.edge.halfWidth < NARROW_M) {
      p.passOn = -1;
      p.heldSec = 0;
      return null;
    }
    if (p.passOn === road.to.id && (kin.reverseSec > 0 || notPast(me, car))) return p.passToM;
    p.passOn = -1;
    if (!this.isInWay(me, road)) {
      p.heldSec = 0;
      return null;
    }
    const stands = flatLength(kin.body.velocity.x, kin.body.velocity.z) < STANDS_MS;
    // One who only waits at the light, or in the queue for it, holds nobody up.
    const rest = others.filter((o) => o !== self);
    if (waitsItsTurn(car.x, car.z, car.y, ux, uz, road.toStopM - ((car.x - me.self.x) * ux + (car.z - me.self.z) * uz), road.light, rest)) {
      // As for other drivers, some of the wait at red counts, or a car left standing at a light would hold it for several greens.
      if (stands && p.heldSec < SWERVE.fedUpSec - SWERVE.afterGreenSec) p.heldSec += dt;
      return null;
    }
    if (stands) p.heldSec += dt;
    if (p.heldSec < SWERVE.afterPlayerSec || kin.reverseSec > 0) return null;
    // Whoever has waited long enough may end in the junction, on green: past the car by its middle, where there is no lane to be back in yet.
    const roomM = road.staysGreen && p.heldSec >= SWERVE.fedUpSec ? road.toJunctionM + BACK_ROOM_M : road.toStopM;
    const outM = Math.min(SWERVE.offsetM, road.lane + road.edge.halfWidth / 2);
    const ways = [...rightsOf(me, car, SWERVE), ...(p.heldSec >= SWERVE.afterGreenSec ? leftsOf(me, car, outM, SWERVE) : [])].filter((to) => roadFree(me, car, to, roomM, rest, SWERVE));
    if (ways.length === 0) return null;
    const near = rest.filter((o) => flatLength(o.x - me.self.x, o.z - me.self.z) < NEAR_M);
    const standing = near.filter((o) => (o.speedMs ?? 0) < STANDS_MS).map(footprint);
    let backM = SWERVE.backM;
    while (backM > 0 && !freeBehind(me.self, backM, near.map(footprint))) backM--;
    const way = planPass(me, ways, [car, ...standing], Math.max(0, backM));
    if (!way) return null;
    p.passOn = road.to.id;
    p.passToM = way.lateral;
    if (way.backM > 0) {
      // Too near to swing out: back a little first.
      kin.reverseMs = SWERVE.backMs;
      kin.reverseSec = way.backM / SWERVE.backMs;
    }
    return way.lateral;
  }

  /** Steers it along that way. */
  public steer(body: Readonly<AgentPhysicsBody>, road: Readonly<PatrolRoad>, lateral: number, limitMs: number, steer: SteeringComponent): void {
    const { from, ux, uz } = road;
    const at = (body.position.x - from.x) * ux + (body.position.z - from.z) * uz + PASS_AIM_M;
    steer.seek(from.x + ux * at - uz * lateral, from.z + uz * at + ux * lateral, Math.min(limitMs, swingSpeed(minTurnRadiusFor(body))), 2.6);
    steer.signal = lateral < road.lane ? -1 : 1;
  }

  /** Has it stop short of the player's standing car, whatever it steers for, and think again. */
  public keepOff(p: PoliceBrainComponent, kin: Readonly<KinematicBodyComponent>, steer: SteeringComponent): void {
    if ((this.car.speedMs ?? 0) >= STANDS_MS || kin.reverseSec > 0) return;
    if (!drivesInto(footprint(asObstacle(kin.body)), steer.targetX, steer.targetZ, minTurnRadiusFor(kin.body), this.car, NOSE_M)) return;
    steer.targetSpeed = 0;
    if (flatLength(kin.body.velocity.x, kin.body.velocity.z) < STOPPED_MS) p.passOn = -1;
  }

  private driver(body: Readonly<AgentPhysicsBody>, { from, ux, uz, lane, edge }: Readonly<PatrolRoad>): DriverOnRoad {
    const { x, z } = body.position;
    return {
      self: footprint(asObstacle(body)),
      dirX: ux, dirZ: uz,
      from: (z - from.z) * ux - (x - from.x) * uz,
      lane,
      halfRoad: edge?.halfWidth ?? 0,
      circleM: minTurnRadiusFor(body),
    };
  }

  /** Whether the player's car is ahead of it in its lane. */
  private isInWay(me: Readonly<DriverOnRoad>, { ux, uz }: Readonly<PatrolRoad>): boolean {
    const { car } = this;
    const [dx, dz] = [car.x - me.self.x, car.z - me.self.z];
    const ahead = dx * ux + dz * uz;
    const right = me.from + dz * ux - dx * uz;
    const across = Math.abs(Math.sin(car.headingRad) * uz - Math.cos(car.headingRad) * ux) * car.halfLength;
    return Math.abs(car.y - me.self.y) < LEVEL_M && ahead > 0 && ahead < GAP.lookAheadM && Math.abs(right - me.lane) < LANE_HALF_M + across;
  }
}

const asObstacle = ({ position: { x, y, z }, headingRad, halfWidth, halfLength }: Readonly<AgentPhysicsBody>): TrafficObstacle => ({ x, y, z, headingRad, halfWidth, halfLength });
export const footprint = (o: Readonly<TrafficObstacle>): CarFootprint => ({ x: o.x, y: o.y ?? 0, z: o.z, headingRad: o.headingRad, halfWidth: o.halfWidth ?? 1, halfLength: o.halfLength ?? 2.2 });
