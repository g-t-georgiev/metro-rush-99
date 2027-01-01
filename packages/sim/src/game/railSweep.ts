import { boxLocalPoint, type StaticCollider } from '../engine/physics';
import { clamp } from '../engine/math';
import type { CityRoadGraph } from './cityBake';
import { type CurveDriver, straightRun, turnCurveAim } from './turnCurve';

/*
 * Which turns on raised roads are too tight for a vehicle: it is driven through
 * the turn once, on the curve it would really take, past the rails that are
 * really there. Each turn is worked out when a driver first asks and then
 * remembered. The answer depends on nothing else, so runs stay repeatable.
 */

type RoadNode = CityRoadGraph['nodes'][number];
type Rail = Exclude<StaticCollider, { kind: 'ramp' }>;
type Grid = { queryRadius(x: number, z: number, radius: number, out: StaticCollider[]): StaticCollider[] };

/** Junctions lower than this have no rails. */
const RAISED_M = 0.5;
/** It starts this far before the junction and is through this far past it. */
const BEFORE_M = 20;
const AFTER_M = 22;
/** This near to the end of its lane it goes by the next road. */
const SWITCH_M = 6.5;
/** Only what it touches this near to the junction is the turn's fault. */
const TURN_M = 16;
/** One step of the drive. */
const STEP_M = 0.5;
/** Rails this far round the junction can matter. */
const REACH_M = 24;
/** How high over the road a rail meets the body: from here, and up by this much. */
const BODY_LOW_M = 0.65;
const BODY_HIGH_M = 0.6;

/** The vehicle and how it drives, `carrot` and `radiusM` as in its curve; `circleM` is the tightest circle it can drive. */
export interface SweptCar extends CurveDriver {
  circleM: number;
}

export class RailSweep {
  private readonly known = new Map<string, boolean>();
  private readonly near: StaticCollider[] = [];
  private readonly spot = { x: 0, z: 0 };

  constructor(
    private readonly nodes: readonly RoadNode[],
    private readonly grid: Grid,
  ) {}

  /** Whether `car` would touch a rail going `from`, `at`, `to`. */
  public touches(car: Readonly<SweptCar>, from: number, at: number, to: number): boolean {
    const junction = this.nodes[at];
    if (!junction || (junction.y ?? 0) < RAISED_M || junction.neighbors.length < 3 || !this.nodes[from] || !this.nodes[to]) return false;
    const key = `${from}>${at}>${to}:${car.halfLength}:${car.halfWidth}:${car.roadTo(from, at).lane}:${car.roadTo(at, to).lane}`;
    let touches = this.known.get(key);
    if (touches === undefined) {
      touches = this.drive(car, this.nodes[from], junction, this.nodes[to]);
      this.known.set(key, touches);
    }
    return touches;
  }

  private drive(car: Readonly<SweptCar>, from: RoadNode, at: RoadNode, to: RoadNode): boolean {
    const floor = (at.y ?? 0) + BODY_LOW_M;
    const rails = this.grid
      .queryRadius(at.x, at.z, REACH_M, this.near)
      .filter((c): c is Rail => c.kind === 'box' && c.max.y > floor && c.min.y < floor + BODY_HIGH_M);
    if (rails.length === 0) return false;
    const way = (a: RoadNode, b: RoadNode) => {
      const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      return { len, x: (b.x - a.x) / len, z: (b.z - a.z) / len };
    };
    const come = way(from, at);
    const go = way(at, to);
    const laneIn = car.roadTo(from.id, at.id).lane;
    const laneOut = car.roadTo(at.id, to.id).lane;
    const start = Math.min(BEFORE_M, straightRun(this.nodes, at, from));
    const end = Math.min(AFTER_M, straightRun(this.nodes, at, to));
    let x = at.x - come.x * start - come.z * laneIn;
    let z = at.z - come.z * start + come.x * laneIn;
    let heading = Math.atan2(-come.x, -come.z);
    const ahead = { prevNodeId: -1, nextNodeId: to.id };
    const begun = { prevNodeId: from.id, nextNodeId: -1 };
    let through = false;
    const here = { ...car, spot: { x, z, circleM: car.circleM } };
    for (let driven = 0; driven < start + end; driven += STEP_M) {
      here.spot.x = x;
      here.spot.z = z;
      const out = (x - at.x) * go.x + (z - at.z) * go.z;
      const before = (at.x - x) * come.x + (at.z - z) * come.z;
      // As in traffic: close to the end of its lane it goes by the next road.
      through ||= before < 0 || Math.hypot(at.x - come.z * laneIn - x, at.z + come.x * laneIn - z) < SWITCH_M;
      if (out >= end) return false;
      const curve = through ? turnCurveAim(this.nodes, begun, at, to, out, here) : turnCurveAim(this.nodes, ahead, from, at, come.len - before, here);
      const [road, lane, along] = through ? [go, laneOut, out + car.carrot] : [come, laneIn, car.carrot - before];
      const aimX = curve?.x ?? at.x + road.x * along - road.z * lane;
      const aimZ = curve?.z ?? at.z + road.z * along + road.x * lane;
      const wish = Math.atan2(-(aimX - x), -(aimZ - z));
      const most = STEP_M / car.circleM;
      heading += clamp(Math.atan2(Math.sin(wish - heading), Math.cos(wish - heading)), -most, most);
      x -= Math.sin(heading) * STEP_M;
      z -= Math.cos(heading) * STEP_M;
      if (Math.hypot(x - at.x, z - at.z) < TURN_M && this.meets(rails, x, z, heading, car)) return true;
    }
    return false;
  }

  private meets(rails: readonly Rail[], x: number, z: number, heading: number, car: Readonly<SweptCar>): boolean {
    const fx = -Math.sin(heading);
    const fz = -Math.cos(heading);
    for (const rail of rails) {
      for (let l = -1; l <= 1; l += 0.5) {
        for (let w = -1; w <= 1; w += 2) {
          const px = x + fx * l * car.halfLength - fz * w * car.halfWidth;
          const pz = z + fz * l * car.halfLength + fx * w * car.halfWidth;
          const p = rail.turn ? boxLocalPoint(rail.turn, px, pz, this.spot) : { x: px, z: pz };
          if (p.x > rail.min.x && p.x < rail.max.x && p.z > rail.min.z && p.z < rail.max.z) return true;
        }
      }
    }
    return false;
  }
}
