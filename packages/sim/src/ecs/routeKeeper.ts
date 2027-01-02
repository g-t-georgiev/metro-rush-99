import type { DrivingRules } from '@metro/content';
import { clamp, flatLength } from '../engine/math';
import type { AgentPhysicsBody } from '../engine/physics';
import type { CitySim } from '../game/citySim';
import { RACER_TUNING } from '../game/content/racerTuning';
import { wrongWayCost } from '../game/drivingRules';
import { findRoadPathOn, planRoadRoute, RAMP_SIDE_M, roadStartBefore, type RoutePoint } from '../game/roadRoute';
import { roadsFor, shortcutPrice } from '../game/shortcutRoads';
import { CarPasser } from './carPasser';
import type { KinematicBodyComponent } from './components';

const { route: ROUTE, street: STREET } = RACER_TUNING;
/** Closing in on its line at least this fast, a car is on its way back to it, m/s. */
const CLOSING_MS = 1;
/** Where the usual place on the line is behind a corner, nearer ones are tried, and then some further back: the way onto a ramp is at its foot. */
const AIM_SHARES = [1, 0.5, 0.2, -0.4, -1, -2, -3] as const;

type Point = Readonly<{ x: number; z: number }>;

/** What a driver on a planned way keeps in mind; `route[routeIndex - 1]` to `route[routeIndex]` is the line it drives. */
export interface RouteDriver {
  route: RoutePoint[];
  routeIndex: number;
  /** How long it has been off its way, s. */
  offWaySec: number;
  /** Where it last had to back out, how often it did there, and whether it is doing so now. */
  wedgeX: number;
  wedgeZ: number;
  wedges: number;
  backing: boolean;
}

/** Keeps a racing driver on its way by road, and plans another from where it is once that one is lost. */
export class RouteKeeper {
  private readonly passer = new CarPasser();
  private readonly wrongWayCost: number;

  private readonly shortcutM: number;

  constructor(private readonly rules: Readonly<Pick<DrivingRules, 'oneWay' | 'shortcuts'>>) {
    this.wrongWayCost = wrongWayCost(rules);
    this.shortcutM = shortcutPrice(rules);
  }

  /**
   * The quickest way to `to` from where the car is: by the road under it, not
   * one overhead, and going on as it faces unless turning round is shorter by
   * more than that costs. After wedging twice in one place it goes another way.
   */
  public plan(city: CitySim, body: Readonly<AgentPhysicsBody>, d: RouteDriver, to: Readonly<{ x: number; y?: number; z: number }>): void {
    const { x, z } = body.position;
    const y = wheelsY(body);
    const going = { x: -Math.sin(body.headingRad), z: -Math.cos(body.headingRad), turnRoundM: y > RAMP_SIDE_M ? ROUTE.turnRoundRaisedM : ROUTE.turnRoundM, levelM: ROUTE.levelM };
    const clearTo = (toX: number, toY: number, toZ: number): boolean => this.passer.corridorClear(city, x, body.position.y, z, toX, toY + body.position.y - y, toZ);
    const failed = d.wedges >= 2 ? d.route[d.routeIndex]?.node : undefined;
    const avoid = failed === undefined ? undefined : { node: failed, costM: ROUTE.otherWayM };
    const roads = roadsFor(city, this.rules);
    const way = planRoadRoute(roads, x, z, to.x, to.z, this.wrongWayCost, { from: y, to: to.y ?? 0, shortcutM: this.shortcutM, going: { ...going, avoid, clearTo } });
    // The line starts with that road: straight for its end a car could cut through a building.
    const first = way[0]?.node;
    const start = first === undefined ? null : roadStartBefore(roads, { x, y, z }, first);
    d.route = start ? [start, ...way] : way;
    d.routeIndex = start ? 1 : 0;
    d.offWaySec = 0;
  }

  /** Goes on from the junction `endId`, where its way ends, to `toId`, so that the way there, and its line, stay as they are; false if it would have to turn round. */
  public goOn(city: CitySim, d: RouteDriver, endId: number, toId: number): boolean {
    const roads = roadsFor(city, this.rules);
    const { nodes } = roads;
    const end = nodes[endId];
    let last = d.route.length - 1;
    while (last > 0 && flatLength(d.route[last].x - end.x, d.route[last].z - end.z) < 1) last--;
    const [, ...more] = findRoadPathOn(roads, d.route[last].node ?? -1, endId, toId, this.wrongWayCost, this.shortcutM);
    if (more.length === 0) return false;
    const passed = Math.max(0, d.routeIndex - 1);
    d.route = [...d.route.slice(passed, last + 1), ...[endId, ...more].map((node) => ({ x: nodes[node].x, z: nodes[node].z, y: nodes[node].y ?? 0, node }))];
    d.routeIndex -= passed;
    return true;
  }

  /** Goes on to the next point of the way once this one is reached, on its own level. */
  public advance(body: Readonly<AgentPhysicsBody>, d: RouteDriver, reachM: number): void {
    const { x, z } = body.position;
    for (let at = d.route[d.routeIndex]; at && d.routeIndex < d.route.length - 1; at = d.route[++d.routeIndex]) {
      if (flatLength(at.x - x, at.z - z) >= reachM || Math.abs((at.y ?? 0) - wheelsY(body)) > ROUTE.levelM) return;
    }
  }

  /** It backs off on purpose, for room to go round a car: the first time in one place that is no reason to look for another way. */
  public makesRoom({ position: { x, z } }: Readonly<AgentPhysicsBody>, d: RouteDriver): void {
    if (d.wedges > 0 && flatLength(d.wedgeX - x, d.wedgeZ - z) < ROUTE.sameSpotM) return;
    d.backing = true;
    d.wedges = 1;
    d.wedgeX = x;
    d.wedgeZ = z;
  }

  /** Whether the way has to be planned again: the car had to back out, or it is beside its road, past its turn or on another level, and not coming back. */
  public lost(kin: Readonly<KinematicBodyComponent>, d: RouteDriver, dt: number): boolean {
    const { body } = kin;
    const { x, z } = body.position;
    const backing = kin.reverseSec > 0;
    const wedged = backing && !d.backing;
    d.backing = backing;
    if (wedged) {
      const again = flatLength(d.wedgeX - x, d.wedgeZ - z) < ROUTE.sameSpotM;
      d.wedges = again ? d.wedges + 1 : 1;
      d.wedgeX = x;
      d.wedgeZ = z;
      return true;
    }
    d.offWaySec = !backing && this.offWay(body, d) ? d.offWaySec + dt : 0;
    return d.offWaySec > ROUTE.missedSec;
  }

  /** Where a car steers for that has left its line, as one does in a bend: a little way ahead on it, wherever that is clear. Null while it is on the line. */
  public backToLine(city: CitySim, body: Readonly<AgentPhysicsBody>, d: Readonly<RouteDriver>, speedMs: number): Point | null {
    const to = d.route[d.routeIndex];
    const from = d.route[d.routeIndex - 1];
    if (!from || !to) return null;
    const { x, y, z } = body.position;
    const ride = y - wheelsY(body);
    for (const share of AIM_SHARES) {
      const at = backToLine(from, to, body.position, speedMs, share);
      if (!at) continue;
      const height = (from.y ?? 0) + ((to.y ?? 0) - (from.y ?? 0)) * at.t;
      if (this.passer.corridorClear(city, x, y, z, at.x, height + ride, at.z)) return at;
    }
    // Beside a ramp it goes for its foot, whatever is in between: there is no way up from here.
    const line = lineOf(from, to, body.position);
    const height = line ? (from.y ?? 0) + ((to.y ?? 0) - (from.y ?? 0)) * clamp(line.along / line.length, 0, 1) : 0;
    const below = line !== null && line.off > STREET.onLineM && height - wheelsY(body) > RAMP_SIDE_M;
    return below && Math.abs((from.y ?? 0) - wheelsY(body)) < RAMP_SIDE_M ? from : null;
  }

  private offWay(body: Readonly<AgentPhysicsBody>, d: Readonly<RouteDriver>): boolean {
    const to = d.route[d.routeIndex];
    const from = d.route[d.routeIndex - 1];
    const line = from && to && lineOf(from, to, body.position);
    if (!line) return false;
    const t = clamp(line.along / line.length, 0, 1);
    const level = Math.abs((from.y ?? 0) + ((to.y ?? 0) - (from.y ?? 0)) * t - wheelsY(body));
    if (level > (line.off > ROUTE.besideM ? RAMP_SIDE_M : ROUTE.levelM)) return true;
    const [nx, nz] = [from.x + (to.x - from.x) * t - body.position.x, from.z + (to.z - from.z) * t - body.position.z];
    const apart = flatLength(nx, nz);
    return apart > ROUTE.missedM && (body.velocity.x * nx + body.velocity.z * nz) / apart < CLOSING_MS;
  }
}

/**
 * The place on the line from `from` to `to` that a car beside it steers for, and how far along that is (0..1): straight for
 * `to` it would drive along the sidewalk for the rest of the street. Null on the line, and too near its end.
 */
export function backToLine(from: Point | undefined, to: Point, at: Point, speedMs: number, share = 1): { x: number; z: number; t: number } | null {
  const line = from && lineOf(from, to, at);
  if (!line || line.off < STREET.onLineM) return null;
  const t = Math.max(0, clamp(line.along, 0, line.length) + share * Math.max(STREET.backAimM, speedMs * STREET.backAimSec)) / line.length;
  return t >= 1 ? null : { x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t, t };
}

/** The height of the road under a car. */
const wheelsY = (body: Readonly<AgentPhysicsBody>): number => body.position.y - (body.rideHeight ?? 0.65);

/** How far along the line from `from` to `to` a place is, and how far off it; null for one with no length. */
function lineOf(from: Point, to: Point, at: Point): { along: number; off: number; length: number } | null {
  const [dx, dz] = [to.x - from.x, to.z - from.z];
  const length = flatLength(dx, dz);
  if (length < 1) return null;
  const [px, pz] = [at.x - from.x, at.z - from.z];
  return { along: (px * dx + pz * dz) / length, off: Math.abs(px * dz - pz * dx) / length, length };
}
