import { AGENT_STEP_HEIGHT, boxWorldDir, type StaticBoxCollider, type StaticCollider } from '../engine/physics';
import type { CitySim } from '../game/citySim';
import type { CityRoadGraph } from '../game/cityBake';
import { type CityRoadEdge, distanceToEdge, edgeHeightAt, edgesNear, roadEdgeKey } from '../game/roadNetwork';

/*
 * How much room there is on either side of a line along a road: the asphalt,
 * and the strip beside it (curb, sidewalk, grass) that a racing line may use
 * too, as far as it is dry, level and clear of walls and posts.
 */

/** Metres from the line to one side. */
export interface SideRoom {
  /** To the edge of the road. */
  roadM: number;
  /** As far as a racing line may go. */
  lineM: number;
}

export interface CorridorRoom {
  left: SideRoom;
  right: SideRoom;
}

type CorridorCity = Pick<CitySim, 'roadGraph' | 'spatialGrid' | 'getSurfaceAt' | 'groundHeightAt'>;

const STEP_M = 0.5;
/** Where the line leaves every road, as on a yard, it has this much to either side. */
const NO_ROAD_M = 4;
/** Roads further apart in height than this are not one surface. */
const LEVEL_M = 1;
/** A road higher than this has no ground beside it. */
const GROUND_M = 0.3;
/** Where a rail begins within this far on, the line keeps so much further from it than from one beside it, m. */
const RAIL_AHEAD_M = 30;
const RAIL_ROOM_M = 2.5;
/** A piece of rail whose middle is no further on than this is beside the line, m. */
const RAIL_LONG_M = 5;
/** One nearer to the middle than this stands across the road, and one further beside it than this is another road's, m. */
const RAIL_BESIDE_M = 2;
/** Solid things count as high up as a car is, m. */
const CAR_HEIGHT_M = 1.3;
/** The road that runs along the line is the one meant, not one that crosses it: worth this many metres. */
const ALONG_M = 6;
/** And each metre it is above or below it as many. */
const PER_LEVEL_M = 3;

/** How much of a tire's grip the ground at (x, z) leaves. */
export function groundGrip(city: Pick<CitySim, 'getSurfaceAt'>, x: number, z: number): number {
  if (!city.getSurfaceAt) return 1.0;
  const surf = city.getSurfaceAt(x, z);
  if (surf === 'sidewalk') return 0.92;
  if (surf === 'grass') return 0.62;
  if (surf === 'water') return 0.35;
  return 1.0;
}

export class RoadCorridor {
  private readonly near: StaticCollider[] = [];
  private readonly scratch: StaticCollider[] = [];
  private readonly ahead: StaticBoxCollider[] = [];
  private readonly turned = { x: 0, z: 0 };

  /** `besideM`: how much of the strip beside the road the line may use. `roads`: those the line may be on, with shortcuts or without (`roadsFor`). */
  constructor(
    private readonly city: CorridorCity,
    private readonly besideM: number,
    private readonly roads: CityRoadGraph = city.roadGraph,
  ) {}

  /** The room round (x, z) on a line along (tx, tz), for `halfStepM` of it either way; `lineY` is how high its road is, where that is known. */
  public roomAt(x: number, z: number, tx: number, tz: number, halfStepM: number, lineY?: number): CorridorRoom {
    const { nodes, edges } = this.roads;
    let own = null;
    let best = Infinity;
    for (const e of edges ? edgesNear(nodes, edges, x, z) : []) {
      const [a, b] = [nodes[e.a], nodes[e.b]];
      const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const along = Math.abs(((b.x - a.x) * tx + (b.z - a.z) * tz) / len);
      const cost = distanceToEdge(nodes, e, x, z) + (1 - along) * ALONG_M + (lineY === undefined ? 0 : Math.abs(edgeHeightAt(nodes, e, x, z) - lineY) * PER_LEVEL_M);
      if (cost < best) [best, own] = [cost, e];
    }
    const y = own ? edgeHeightAt(nodes, own, x, z) : 0;
    const halfWidth = own?.halfWidth ?? NO_ROAD_M;
    // Across open ground there is no more room than the map says.
    const besideM = own && this.roads.ways?.pieces.has(roadEdgeKey(own.a, own.b)) ? 0 : this.besideM;
    this.near.length = 0;
    this.city.spatialGrid.queryRadius(x, z, halfWidth + besideM + halfStepM + 1, this.near);
    this.ahead.length = 0;
    const mid = RAIL_AHEAD_M / 2;
    for (const c of this.city.spatialGrid.near(x + tx * mid, z + tz * mid, mid + halfWidth, this.scratch)) if (c.kind === 'box' && c.barrier) this.ahead.push(c);
    const side = (nx: number, nz: number): SideRoom => {
      const roadM = own ? this.roadTo(x, z, nx, nz, y, own) : halfWidth;
      const solidM = Math.min(this.solidAt(x, z, nx, nz, y, halfStepM), this.railAhead(x, z, tx, tz, nx, nz, y, halfWidth));
      return { roadM: Math.min(roadM, solidM), lineM: Math.min(roadM + this.stripFrom(x, z, nx, nz, y, roadM, besideM), solidM) };
    };
    return { left: side(tz, -tx), right: side(-tz, tx) };
  }

  /** What the ground leaves of the grip where a shortcut runs; 1 on the roads. */
  public shortcutGrip(x: number, z: number): number {
    const { nodes, edges, ways } = this.roads;
    if (!ways || !edges) return 1;
    let across = false;
    for (const e of edgesNear(nodes, edges, x, z)) {
      if (distanceToEdge(nodes, e, x, z) > e.halfWidth) continue;
      if (!ways.pieces.has(roadEdgeKey(e.a, e.b))) return 1;
      across = true;
    }
    return across ? groundGrip(this.city, x, z) : 1;
  }

  /** How far the asphalt goes on at this height, up to the road's own half width. */
  private roadTo(x: number, z: number, nx: number, nz: number, y: number, own: CityRoadEdge): number {
    const { nodes, edges } = this.roads;
    const mostM = own.halfWidth;
    const holds = (e: CityRoadEdge, px: number, pz: number) => distanceToEdge(nodes, e, px, pz) <= e.halfWidth + 1e-3 && Math.abs(edgeHeightAt(nodes, e, px, pz) - y) < LEVEL_M;
    let far = 0;
    while (far < mostM) {
      const next = Math.min(mostM, far + STEP_M);
      const [px, pz] = [x + nx * next, z + nz * next];
      if (!holds(own, px, pz) && !edgesNear(nodes, edges!, px, pz).some((e) => holds(e, px, pz))) break;
      far = next;
    }
    return far;
  }

  /** How much of the strip past the road can be driven on. */
  private stripFrom(x: number, z: number, nx: number, nz: number, y: number, fromM: number, besideM: number): number {
    if (y > GROUND_M) return 0;
    let wide = 0;
    while (wide < besideM) {
      const next = Math.min(besideM, wide + STEP_M);
      const [px, pz] = [x + nx * (fromM + next), z + nz * (fromM + next)];
      if (this.city.getSurfaceAt(px, pz, 0) === 'water' || Math.abs(this.city.groundHeightAt(px, pz, 0, GROUND_M)) > GROUND_M) break;
      wide = next;
    }
    return wide;
  }

  /** How far over a line may be where a rail begins further on, so that a car that comes wide out of a bend does not end up on the wrong side of it. */
  private railAhead(x: number, z: number, tx: number, tz: number, nx: number, nz: number, y: number, halfWidth: number): number {
    let nearest = Infinity;
    for (const c of this.ahead) {
      const [dx, dz] = [(c.min.x + c.max.x) / 2 - x, (c.min.z + c.max.z) / 2 - z];
      const along = dx * tx + dz * tz;
      const side = dx * nx + dz * nz;
      if (along < 0 || along > RAIL_AHEAD_M || side < RAIL_BESIDE_M || side > halfWidth + RAIL_BESIDE_M || c.min.y > y + CAR_HEIGHT_M) continue;
      // Beside a rail already: it is kept off that one.
      if (along < RAIL_LONG_M) return Infinity;
      nearest = Math.min(nearest, side - RAIL_ROOM_M);
    }
    return Math.max(nearest, RAIL_BESIDE_M);
  }

  /** How far off the nearest wall or post on that side is, beside this piece of the line. */
  private solidAt(x: number, z: number, nx: number, nz: number, y: number, halfStepM: number): number {
    let nearest = Infinity;
    for (const c of this.near) {
      if (c.kind !== 'box' || c.max.y < y + AGENT_STEP_HEIGHT || c.min.y > y + CAR_HEIGHT_M) continue;
      nearest = Math.min(nearest, this.boxSide(c, x, z, nx, nz, halfStepM));
    }
    return nearest;
  }

  /** The nearest a box comes to the line on the side of (nx, nz); Infinity off that side, or right across the line. */
  private boxSide(c: StaticBoxCollider, x: number, z: number, nx: number, nz: number, halfStepM: number): number {
    const [cx, cz] = [(c.min.x + c.max.x) / 2, (c.min.z + c.max.z) / 2];
    const [hx, hz] = [(c.max.x - c.min.x) / 2, (c.max.z - c.min.z) / 2];
    const { turned } = this;
    // Its two half axes, as (to the side, along the line).
    const axis = (ax: number, az: number): [number, number] => {
      if (c.turn) boxWorldDir(c.turn, ax, az, turned);
      else [turned.x, turned.z] = [ax, az];
      return [turned.x * nx + turned.z * nz, turned.x * nz - turned.z * nx];
    };
    const [ux, uz] = [axis(hx, 0), axis(0, hz)];
    const side = (cx - x) * nx + (cz - z) * nz;
    const along = (cx - x) * nz - (cz - z) * nx;
    const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [side + a * ux[0] + b * uz[0], along + a * ux[1] + b * uz[1]]);
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < 4; i++) {
      const [p, q] = [corners[i], corners[(i + 1) % 4]];
      // The part of this edge that is beside the piece of the line.
      const d = q[1] - p[1];
      let [t0, t1] = [0, 1];
      if (Math.abs(d) < 1e-6) {
        if (Math.abs(p[1]) > halfStepM) continue;
      } else {
        const [a, b] = [(-halfStepM - p[1]) / d, (halfStepM - p[1]) / d];
        t0 = Math.max(0, Math.min(a, b));
        t1 = Math.min(1, Math.max(a, b));
        if (t0 > t1) continue;
      }
      for (const t of [t0, t1]) {
        const s = p[0] + (q[0] - p[0]) * t;
        lo = Math.min(lo, s);
        hi = Math.max(hi, s);
      }
    }
    return hi <= 0 || lo <= 0 ? Infinity : lo;
  }
}
