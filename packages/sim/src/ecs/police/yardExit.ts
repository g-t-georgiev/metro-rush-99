import type { PoliceTuning } from '@metro/content';
import { clamp, flatLength, type Vec3 } from '../../engine/math';
import type { CitySim } from '../../game/citySim';
import { patrolWays } from '../../game/oneWay';
import { type CityRoadEdge, distanceToEdge, edgeHeightAt, edgesNear } from '../../game/roadNetwork';
import { speedLimitAt } from '../../game/speedLimits';
import type { TrafficObstacle } from '../../game/trafficRules';
import { DEFAULT_RIDE_M } from '../aiSystems';
import type { KinematicBodyComponent, PoliceBrainComponent, RouteFollowerComponent, SteeringComponent } from '../components';
import { freeBehind } from '../traffic/wayPast';
import { footprint } from './patrolPass';
import { SightLine } from './sightLine';

/** Slower than this it gets nowhere, m/s. */
const STANDS_MS = 0.6;
/** It backs on for this long at a time, s: as long as there is this much room behind it, m. */
const GO_ON_SEC = 0.25;
const ROOM_M = 1;
/** Cars further off than this are not behind it, m. */
const NEAR_M = 10;
/** A road that far above or below the wheels is not one it can get onto from there, m. */
const LEVEL_M = 1;
/** This far inside the edge it is on the road again, m. */
const INSIDE_M = 2;
/** With none in sight, a road counts as this much further off, m. */
const HIDDEN_M = 40;

/**
 * How a free cop left in a yard or a gap after a chase gets back to the road:
 * there is no room to turn, and the car before its nose is no queue. So it
 * picks the nearest road it can get onto and backs out to it, tail first.
 */
export class YardExit {
  private readonly sight = new SightLine();

  /** After its driving is worked out for this step. `self` is its own among `cars`. */
  public drive(city: CitySim, p: PoliceBrainComponent, route: RouteFollowerComponent, kin: KinematicBodyComponent, steer: SteeringComponent, self: Readonly<TrafficObstacle> | undefined, cars: readonly TrafficObstacle[], rules: Readonly<PoliceTuning['patrol']['backOut']>, dt: number): void {
    const { position: at, headingRad, velocity } = kin.body;
    const stands = flatLength(velocity.x, velocity.z) < STANDS_MS;
    if (p.jamSec < rules.afterSec) {
      // Rocking to and fro against the walls counts as well as standing.
      const stuck = self !== undefined && steer.hasTarget && (stands || kin.reverseSec > 0) && speedLimitAt(city.roadGraph, at.x, at.y - DEFAULT_RIDE_M, at.z) === null;
      if (stuck) p.jamSec += dt;
      else if (!self || !steer.hasTarget || flatLength(velocity.x, velocity.z) > rules.speedMs) p.jamSec = 0;
      return;
    }
    const { nodes } = city.roadGraph;
    const road = this.wayOut(city, at);
    if (!self || !road) {
      p.jamSec = 0;
      return;
    }
    if (distanceToEdge(nodes, road, at.x, at.z) < road.halfWidth - INSIDE_M) {
      p.jamSec = 0;
      const from = this.startOf(city, road, headingRad);
      route.goOnTo(-1);
      route.prevNodeId = -1;
      route.currentNodeId = from;
      route.targetNodeId = from === road.a ? road.b : road.a;
      return;
    }
    // Up against something for a while: its usual way for a bit, for another angle.
    p.jamSec = stands ? p.jamSec + dt : rules.afterSec;
    if (p.jamSec > rules.afterSec + rules.stuckSec) {
      p.jamSec = 0;
      return;
    }
    const to = nearestOn(nodes, road, at);
    steer.seek(to.x, to.z, rules.speedMs, steer.turnRate);
    if (-Math.sin(headingRad) * (to.x - at.x) - Math.cos(headingRad) * (to.z - at.z) >= 0) return;
    const me = footprint(self);
    steer.tailFirst = true;
    if (!freeBehind(me, ROOM_M, cars.filter((o) => o !== self && flatLength(o.x - me.x, o.z - me.z) < NEAR_M).map(footprint))) {
      // Whoever is behind it goes first.
      steer.targetSpeed = 0;
      kin.reverseSec = 0;
      p.jamSec = rules.afterSec;
      return;
    }
    kin.reverseMs = rules.speedMs;
    kin.reverseSec = Math.max(kin.reverseSec, GO_ON_SEC);
  }

  /** The nearest road on its level, if there is one with nothing solid in between. */
  private wayOut(city: CitySim, at: Readonly<Vec3>): CityRoadEdge | null {
    const { nodes, edges = [] } = city.roadGraph;
    let best: CityRoadEdge | null = null;
    let bestM = Infinity;
    for (const e of edgesNear(nodes, edges, at.x, at.z)) {
      const offM = distanceToEdge(nodes, e, at.x, at.z) - e.halfWidth;
      if (offM >= bestM) continue;
      const to = nearestOn(nodes, e, at);
      const y = edgeHeightAt(nodes, e, to.x, to.z) + DEFAULT_RIDE_M;
      if (Math.abs(y - at.y) > LEVEL_M) continue;
      const m = offM + (this.sight.clear(city, at, { x: to.x, y, z: to.z }, 0) ? 0 : HIDDEN_M);
      if (m < bestM) [best, bestM] = [e, m];
    }
    return best;
  }

  /** From which of its ends a road is driven the way a car there faces, if that way is allowed. */
  private startOf({ roadGraph: { nodes } }: CitySim, { a, b }: Readonly<CityRoadEdge>, headingRad: number): number {
    const along = -Math.sin(headingRad) * (nodes[b].x - nodes[a].x) - Math.cos(headingRad) * (nodes[b].z - nodes[a].z) >= 0;
    const [from, to] = along ? [a, b] : [b, a];
    return patrolWays(nodes[from]).includes(to) ? from : to;
  }
}

/** The point of a road's middle that is nearest. */
function nearestOn(nodes: CitySim['roadGraph']['nodes'], { a, b }: Readonly<CityRoadEdge>, at: Readonly<{ x: number; z: number }>): { x: number; z: number } {
  const [dx, dz] = [nodes[b].x - nodes[a].x, nodes[b].z - nodes[a].z];
  const t = clamp(((at.x - nodes[a].x) * dx + (at.z - nodes[a].z) * dz) / (dx * dx + dz * dz || 1), 0, 1);
  return { x: nodes[a].x + dx * t, z: nodes[a].z + dz * t };
}
