import { cellKey } from '../engine/cellKey';
import type { CityRoadNode } from './cityBake';
import { STREET_RULES } from './content/streetRules';
import { type JunctionLegRoad, type LegSpot, MOUTH_TO_BAR_M, MOUTH_TO_STOP_M, roomToWait } from './junctions';
import { leadsIn } from './signalPlans';
import { isSignalized } from './trafficRules';

/*
 * The second light of a road: across the crossing, where those who wait look
 * without turning their head. It shows what the near one shows. Where it could
 * be taken for the light of the next crossing there is none.
 */

const { far: RULES } = STREET_RULES.signals;

/** Why a road has only its near light. */
export type NoFarLight = 'linked' | 'next-crossing' | 'no-room';

export interface FarSpot {
  x: number;
  z: number;
  yawRad: number;
  /** On the drivers' left. */
  left: boolean;
}

/** What the bake knows of the ground. */
export interface FarGround {
  /** Whether a post may stand here, this far off every road. */
  fits(x: number, z: number, offRoadM: number): boolean;
  /** Whether a house or a raised road stands between the two. */
  hidden(x0: number, z0: number, x1: number, z1: number): boolean;
  /** Where the lamps over the road hang, from the post, m. */
  lampOutM: number;
}

const STEP_M = 1;
const CELL_M = 30;

type Point = Readonly<{ x: number; z: number }>;

/** Strips and spots to keep off, each as a line with a width, found by place. */
export class KeptClear {
  private readonly cells = new Map<number, { a: Point; b: Point; radiusM: number }[]>();

  public add(a: Point, b: Point, radiusM: number): void {
    const cell = (v: number) => Math.floor(v / CELL_M);
    for (let i = cell(Math.min(a.x, b.x) - radiusM); i <= cell(Math.max(a.x, b.x) + radiusM); i++) {
      for (let j = cell(Math.min(a.z, b.z) - radiusM); j <= cell(Math.max(a.z, b.z) + radiusM); j++) {
        const list = this.cells.get(cellKey(i, j));
        if (list) list.push({ a, b, radiusM });
        else this.cells.set(cellKey(i, j), [{ a, b, radiusM }]);
      }
    }
  }

  public covers(x: number, z: number): boolean {
    return (this.cells.get(cellKey(Math.floor(x / CELL_M), Math.floor(z / CELL_M))) ?? []).some(({ a, b, radiusM }) => {
      const [dx, dz] = [b.x - a.x, b.z - a.z];
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
      return Math.hypot(x - a.x - dx * t, z - a.z - dz * t) < radiusM;
    });
  }
}

/** The crossings with lights, by place. */
export class LitCrossings {
  private readonly cells = new Map<number, CityRoadNode[]>();

  constructor(nodes: readonly CityRoadNode[]) {
    for (const n of nodes) {
      if (!isSignalized(n)) continue;
      const key = cellKey(Math.floor(n.x / RULES.nextM), Math.floor(n.z / RULES.nextM));
      this.cells.set(key, [...(this.cells.get(key) ?? []), n]);
    }
  }

  /** Whether one lies ahead of who drives along (dirX, dirZ) over `node`, near enough to be taken for it. */
  public nextTo(node: Readonly<CityRoadNode>, dirX: number, dirZ: number): boolean {
    const [ci, cj] = [Math.floor(node.x / RULES.nextM), Math.floor(node.z / RULES.nextM)];
    for (let i = ci - 1; i <= ci + 1; i++) {
      for (let j = cj - 1; j <= cj + 1; j++) {
        for (const n of this.cells.get(cellKey(i, j)) ?? []) {
          const [dx, dz] = [n.x - node.x, n.z - node.z];
          const far = Math.hypot(dx, dz);
          if (n !== node && far < RULES.nextM && dx * dirX + dz * dirZ > far * RULES.nextCos) return true;
        }
      }
    }
    return false;
  }
}

/** Whether this road gets a light of its own at all: somebody waits on it. */
export const isWaitedOn = (road: Readonly<JunctionLegRoad>): boolean => isSignalized(road.node) && leadsIn(road) && !road.joins && roomToWait(road);

/** Metres past the stop line, and to the right of the middle of the lanes that come in. */
export function seenFrom(road: Readonly<JunctionLegRoad>, wait: Readonly<LegSpot>, x: number, z: number): { pastLineM: number; rightM: number } {
  const [dx, dz] = [x - wait.x, z - wait.z];
  return {
    pastLineM: -(dx * wait.ux + dz * wait.uz) - (MOUTH_TO_STOP_M - MOUTH_TO_BAR_M),
    rightM: dx * wait.uz - dz * wait.ux - (road.edge.oneWay ? 0 : wait.edge.halfWidth / 2),
  };
}

/** Where the far light of a road stands, or why it has none. */
export function farSpot(road: Readonly<JunctionLegRoad>, legs: readonly Readonly<JunctionLegRoad>[], crossings: LitCrossings, ground: FarGround): FarSpot | NoFarLight {
  const { node } = road;
  if (legs.some((r) => r.joins)) return 'linked';
  const wait = road.at(road.mouthM + MOUTH_TO_STOP_M);
  if (!wait) return 'no-room';
  const ahead = (x: number, z: number): number => -((x - node.x) * wait.ux + (z - node.z) * wait.uz);
  if (crossings.nextTo(node, -wait.ux, -wait.uz)) return 'next-crossing';
  const yawRad = Math.atan2(wait.ux, wait.uz);
  const most = Math.tan((RULES.asideDeg * Math.PI) / 180);
  const middleM = road.edge.oneWay ? 0 : wait.edge.halfWidth / 2;
  for (const side of [1, -1]) {
    for (const offRoadM of RULES.offRoadM) {
      for (let past = RULES.minM; past <= RULES.maxM; past += STEP_M) {
        const fromCar = past + MOUTH_TO_STOP_M - MOUTH_TO_BAR_M;
        const reach = fromCar * most;
        for (let lamp = 0; lamp <= reach; lamp += STEP_M) {
          // The lamps are this far to the side, the post stands further out.
          const right = side * (lamp + ground.lampOutM) + middleM;
          const [x, z] = [wait.x - wait.ux * fromCar + wait.uz * right, wait.z - wait.uz * fromCar - wait.ux * right];
          if (ahead(x, z) <= 0 || !ground.fits(x, z, offRoadM) || ground.hidden(wait.x, wait.z, x, z)) continue;
          const left = (x - node.x) * road.uz - (z - node.z) * road.ux < 0;
          if (left === side > 0) continue;
          return { x, z, yawRad, left };
        }
      }
    }
  }
  return 'no-room';
}
