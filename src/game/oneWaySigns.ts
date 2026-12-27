import type { SurfaceType } from '@metro/sim/engine/physics';
import type { BoxGrid } from '@metro/sim/game/boxGrid';
import type { CityBake } from '@metro/sim/game/cityBake';
import { type JunctionLegRoad, junctionRoads, MOUTH_TO_CROSSING_M } from '@metro/sim/game/junctions';
import { edgeHeightAt } from '@metro/sim/game/roadNetwork';
import type { RaisedRoadIndex } from './raisedRoads';
import { inBox } from './streetTrees';

/*
 * Which way a one-way road runs: arrows painted in its lanes, and signs where
 * it meets other roads. Drawn only: nothing collides with them, and drivers
 * read the road graph instead.
 */

/** An arrow on the asphalt. It points along (-sin yaw, -cos yaw) and rises by `pitchRad` with the road. */
export interface RoadArrow {
  x: number;
  y: number;
  z: number;
  yawRad: number;
  pitchRad: number;
}

/** A sign on the curb. Its face looks along (sin yaw, cos yaw), at the junction. */
export interface RoadSign {
  kind: 'oneWay' | 'noEntry';
  x: number;
  z: number;
  yawRad: number;
}

/** Something already standing on the sidewalk. */
export interface Standing {
  x: number;
  z: number;
  /** How far signs keep from it. */
  clearM: number;
}

export interface SignSite {
  getSurfaceAt(x: number, z: number, y?: number): SurfaceType;
  groundHeightAt(x: number, z: number, y?: number, stepM?: number): number;
}

export const ARROW_LENGTH_M = 3.6;
export const SIGN_HEIGHT_M = 2.9;
/** Half the width of a sign's plate. */
export const SIGN_HALF_M = 0.36;
/** The first arrow past a junction, from the road's mouth, and the ones after it. */
const FIRST_ARROW_M = 12;
const ARROW_EVERY_M = 60;
/** No arrow this near the next junction's mouth: the crossing and the waiting cars are there. */
const ARROW_CLEAR_M = 8;
/** A road narrower than this each side of its middle has one lane. */
const TWO_LANES_HALF_M = 3.5;
/** The road may be this far from the arrow's own plane under its middle; more, and it would sink in or float. */
const FLAT_M = 0.03;
/** From the road's edge to a sign's post. */
const CURB_SETBACK_M = 0.9;
/** Tried in turn, from the road's mouth: past the crossing, or further on if something is in the way. */
const SIGN_AT_M = [0, 2, 4].map((m) => MOUTH_TO_CROSSING_M + 2.5 + m);
/** Two signs of the same road's ends, or of two roads, stand at least this far apart. */
const SIGN_APART_M = 2;
/** A driver would hardly turn into a road that leads back sharper than this (cosine). */
const TURN_BACK_COS = -0.35;

const isOut = (leg: JunctionLegRoad): boolean => leg.edge.a === leg.node.id;

/** Arrows along every one-way road, raised ones too, wherever they lie flat on it. */
export function oneWayArrows(bake: CityBake, site: SignSite): RoadArrow[] {
  const arrows: RoadArrow[] = [];
  const { nodes, edges } = bake.roadGraph;
  const reach = ARROW_LENGTH_M / 2;
  const add = (x: number, z: number, ux: number, uz: number, hintY: number): void => {
    const height = (m: number): number => site.groundHeightAt(x + ux * m, z + uz * m, hintY, 1);
    const [back, middle, front] = [height(-reach), height(0), height(reach)];
    if (Math.abs((back + front) / 2 - middle) > FLAT_M || Math.abs(middle - hintY) > 0.5) return;
    if (site.getSurfaceAt(x, z, middle) !== 'asphalt') return;
    arrows.push({ x, y: (back + front) / 2, z, yawRad: Math.atan2(-ux, -uz), pitchRad: Math.atan2(front - back, ARROW_LENGTH_M) });
  };
  for (const legs of junctionRoads(nodes, edges ?? []).values()) {
    for (const leg of legs) {
      if (!leg.edge.oneWay || !isOut(leg)) continue;
      for (let m = leg.mouthM + FIRST_ARROW_M; m < leg.mouthM + leg.lengthM; m += ARROW_EVERY_M) {
        const spot = leg.at(m);
        if (!spot || !spot.edge.oneWay || leg.lengthM - m < ARROW_CLEAR_M) break;
        const off = spot.edge.halfWidth >= TWO_LANES_HALF_M ? spot.edge.halfWidth / 2 : 0;
        for (const side of off ? [-off, off] : [0]) {
          const x = spot.x - spot.uz * side;
          const z = spot.z + spot.ux * side;
          add(x, z, spot.ux, spot.uz, edgeHeightAt(nodes, spot.edge, x, z));
        }
      }
    }
  }
  return arrows;
}

/** Whether a driver who gets to the junction by another road could turn into `leg`. */
function canBeEntered(leg: JunctionLegRoad, legs: readonly JunctionLegRoad[]): boolean {
  return legs.some((from) => from !== leg && !(from.edge.oneWay && isOut(from)) && -(from.ux * leg.ux + from.uz * leg.uz) > TURN_BACK_COS);
}

/**
 * Signs at the street-level junctions: "one way" on the right of a road that
 * leads away, "no entry" both sides of one that comes in against you. Only where
 * there is another way to pick, on the sidewalk, clear of what stands there.
 */
export function oneWaySigns(bake: CityBake, site: SignSite, walls: BoxGrid, raised: RaisedRoadIndex, standing: readonly Standing[]): RoadSign[] {
  const signs: RoadSign[] = [];
  const { nodes, edges } = bake.roadGraph;
  const limit = bake.halfExtent - 4;
  const taken = new Grid(standing);
  const onGround = (x: number, z: number): boolean => {
    const surface = site.getSurfaceAt(x, z);
    return surface !== 'asphalt' && surface !== 'water';
  };
  /** The whole plate, which reaches out along (ax, az), is off the road and clear of everything. */
  const isFree = (x: number, z: number, ax: number, az: number): boolean => {
    if (Math.abs(x) > limit || Math.abs(z) > limit) return false;
    if (![-SIGN_HALF_M, 0, SIGN_HALF_M].every((m) => onGround(x + ax * m, z + az * m)) || inBox(walls, x, z, SIGN_HALF_M + 0.1) || taken.near(x, z)) return false;
    const over = raised.lowestOver(x, z, SIGN_HALF_M);
    return over === null || over > SIGN_HEIGHT_M + 1.5;
  };
  for (const legs of junctionRoads(nodes, edges ?? []).values()) {
    if ((legs[0]?.node.y ?? 0) > 0.05) continue;
    for (const leg of legs) {
      if (!leg.edge.oneWay || (nodes[leg.to].y ?? 0) > 0.05 || !canBeEntered(leg, legs)) continue;
      const kind = isOut(leg) ? 'oneWay' : 'noEntry';
      for (const side of kind === 'oneWay' ? [1] : [1, -1]) {
        for (const m of SIGN_AT_M) {
          const spot = m < leg.lengthM ? leg.at(leg.mouthM + m) : null;
          if (!spot || !spot.edge.oneWay) break;
          const off = (spot.edge.halfWidth + CURB_SETBACK_M) * side;
          const x = spot.x - spot.uz * off;
          const z = spot.z + spot.ux * off;
          if (!isFree(x, z, -spot.uz, spot.ux)) continue;
          signs.push({ kind, x, z, yawRad: Math.atan2(-spot.ux, -spot.uz) });
          taken.add({ x, z, clearM: SIGN_APART_M });
          break;
        }
      }
    }
  }
  return signs;
}

const CELL_M = 8;

/** What stands where, so that nothing is put up in it. */
class Grid {
  private readonly cells = new Map<string, Standing[]>();

  constructor(items: readonly Standing[]) {
    for (const s of items) this.add(s);
  }

  add(s: Standing): void {
    const key = `${Math.floor(s.x / CELL_M)},${Math.floor(s.z / CELL_M)}`;
    const cell = this.cells.get(key);
    if (cell) cell.push(s);
    else this.cells.set(key, [s]);
  }

  near(x: number, z: number): boolean {
    const [ci, cj] = [Math.floor(x / CELL_M), Math.floor(z / CELL_M)];
    for (let i = ci - 1; i <= ci + 1; i++) {
      for (let j = cj - 1; j <= cj + 1; j++) {
        for (const s of this.cells.get(`${i},${j}`) ?? []) if (Math.hypot(s.x - x, s.z - z) < s.clearM) return true;
      }
    }
    return false;
  }
}
