import { looksOf } from '@metro/sim/game/cityBake';
import { ribbonPoint } from '@metro/sim/game/deckRibbon';
import { cellKey } from '@metro/sim/engine/cellKey';
import { runSteps, type Steps } from '@metro/sim/engine/steps';
import { boxLocalPoint, SpatialHashGrid, StaticCollider } from '@metro/sim/engine/physics';
import type { SurfaceType } from '@metro/sim/engine/physics';
import type { CityBake } from '@metro/sim/game/cityBake';
import { RaisedRoadIndex } from './raisedRoads';

/** A street lamp: a post at the kerb with an arm reaching over the road (roadmap 4.2). */
export interface StreetLamp {
  /** Foot of the post. */
  x: number;
  y: number;
  z: number;
  /** The lamp head, out over the road. */
  headX: number;
  headY: number;
  headZ: number;
  /** Turn of the post so its arm points at the road (radians, like a render yaw). */
  yawRad: number;
}

/** Lamps stand this far apart along a street (staggered from side to side). */
export const LAMP_SPACING_M = 30;
/** On freeway decks, further apart. */
const DECK_LAMP_SPACING_M = 42;
/** Height of the lamp head above the post's foot. */
export const LAMP_HEIGHT_M = 7.2;
/** How far the arm reaches out over the road. */
export const LAMP_ARM_M = 1.8;
/** From the road's edge to the post, on the sidewalk. */
const KERB_SETBACK_M = 0.9;
/** A road higher than this over a lamp's foot, its slab included, passes over the lamp. */
const CLEAR_OF_LAMP_M = LAMP_HEIGHT_M + 1.5;
/** Candidates are tried this often along each road, before spacing thins them out. */
const STEP_M = 3;

/** What lamp placement reads from the simulated city. */
export interface LampSite {
  getSurfaceAt(x: number, z: number, y?: number): SurfaceType;
  spatialGrid: SpatialHashGrid;
}

const scratch: StaticCollider[] = [];
const local = { x: 0, z: 0 };

function insideSolid(site: LampSite, x: number, z: number): boolean {
  scratch.length = 0;
  site.spatialGrid.queryRadius(x, z, 0.6, scratch);
  for (const c of scratch) {
    if (c.kind !== 'box' || c.max.y < 0.8) continue;
    let px = x;
    let pz = z;
    if (c.turn) {
      boxLocalPoint(c.turn, x, z, local);
      px = local.x;
      pz = local.z;
    }
    if (px > c.min.x - 0.4 && px < c.max.x + 0.4 && pz > c.min.z - 0.4 && pz < c.max.z + 0.4) return true;
  }
  return false;
}

/**
 * Lamps along every street of the bake: posts at the kerb,
 * staggered from side to side, never on a road, in water or in a building,
 * and none at a junction (a post there would stand in the crossing road).
 * Freeway decks get lamps on their barriers. Visual only: nothing collides
 * with them, so the simulation and the server never see them.
 */
export function placeStreetLamps(bake: CityBake, site: LampSite): StreetLamp[] {
  return runSteps(streetLampSteps(bake, site));
}

/** `placeStreetLamps`, with places to take a break. */
export function* streetLampSteps(bake: CityBake, site: LampSite): Steps<StreetLamp[]> {
  const lamps: StreetLamp[] = [];
  const looks = looksOf(bake);
  const nodes = bake.roadGraph.nodes;
  const cells = new Map<number, StreetLamp[]>();
  const CELL = LAMP_SPACING_M;
  const tooClose = (x: number, z: number, spacing: number): boolean => {
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      for (let iz = cz - 1; iz <= cz + 1; iz++) {
        const bucket = cells.get(cellKey(ix, iz));
        if (!bucket) continue;
        for (const l of bucket) if (Math.hypot(l.x - x, l.z - z) < spacing) return true;
      }
    }
    return false;
  };
  const add = (lamp: StreetLamp): void => {
    lamps.push(lamp);
    const key = cellKey(Math.floor(lamp.x / CELL), Math.floor(lamp.z / CELL));
    let bucket = cells.get(key);
    if (!bucket) cells.set(key, (bucket = []));
    bucket.push(lamp);
  };
  const limit = bake.halfExtent - 2;
  const raised = new RaisedRoadIndex(bake);

  // Every ground road, bucketed, to keep posts out of any roadway (a crossing street's too).
  const ROAD_CELL = 40;
  const roadCells = new Map<number, CityBake['groundEdges']>();
  for (const e of bake.groundEdges) {
    const A = nodes[e.a];
    const B = nodes[e.b];
    const pad = e.halfWidth + 1;
    for (let ix = Math.floor((Math.min(A.x, B.x) - pad) / ROAD_CELL); ix <= Math.floor((Math.max(A.x, B.x) + pad) / ROAD_CELL); ix++) {
      for (let iz = Math.floor((Math.min(A.z, B.z) - pad) / ROAD_CELL); iz <= Math.floor((Math.max(A.z, B.z) + pad) / ROAD_CELL); iz++) {
        const key = cellKey(ix, iz);
        let bucket = roadCells.get(key);
        if (!bucket) roadCells.set(key, (bucket = []));
        bucket.push(e);
      }
    }
  }
  const onRoad = (x: number, z: number): boolean => {
    const bucket = roadCells.get(cellKey(Math.floor(x / ROAD_CELL), Math.floor(z / ROAD_CELL)));
    if (!bucket) return false;
    for (const e of bucket) {
      const A = nodes[e.a];
      const B = nodes[e.b];
      const dx = B.x - A.x;
      const dz = B.z - A.z;
      const len2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - A.x) * dx + (z - A.z) * dz) / len2));
      if (Math.hypot(A.x + dx * t - x, A.z + dz * t - z) < e.halfWidth + 0.4) return true;
    }
    return false;
  };

  const deckCells = new Map<number, CityBake['deckEdges']>();
  for (const e of bake.deckEdges) {
    const A = nodes[e.a];
    const B = nodes[e.b];
    const pad = e.halfWidth + 1.5;
    for (let ix = Math.floor((Math.min(A.x, B.x) - pad) / ROAD_CELL); ix <= Math.floor((Math.max(A.x, B.x) + pad) / ROAD_CELL); ix++) {
      for (let iz = Math.floor((Math.min(A.z, B.z) - pad) / ROAD_CELL); iz <= Math.floor((Math.max(A.z, B.z) + pad) / ROAD_CELL); iz++) {
        const key = cellKey(ix, iz);
        let bucket = deckCells.get(key);
        if (!bucket) deckCells.set(key, (bucket = []));
        bucket.push(e);
      }
    }
  }
  const hitsDeck = (x: number, z: number, y: number, selfEdge?: CityBake['deckEdges'][number]): boolean => {
    const bucket = deckCells.get(cellKey(Math.floor(x / ROAD_CELL), Math.floor(z / ROAD_CELL)));
    if (!bucket) return false;
    for (const e of bucket) {
      if (e === selfEdge) continue;
      const A = nodes[e.a];
      const B = nodes[e.b];
      const dx = B.x - A.x;
      const dz = B.z - A.z;
      const len2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - A.x) * dx + (z - A.z) * dz) / len2));
      const ey = (A.y ?? 0) + ((B.y ?? 0) - (A.y ?? 0)) * t;
      const d = Math.hypot(A.x + dx * t - x, A.z + dz * t - z);
      if (selfEdge) {
        // Not out of the road below it, nor up through one above.
        if (ey > y - 4.2 && ey < y + LAMP_HEIGHT_M + 1.5 && d < e.halfWidth + 0.9) return true;
      } else {
        // Ground lamp: stay clear of low ramps and overpass footings (< lamp height + margin).
        if (ey < LAMP_HEIGHT_M + 1.5 && d < e.halfWidth + 1.1) return true;
      }
    }
    return false;
  };
  const mapEnds = [...bake.groundBoundaryStubs.map((s) => ({ ...s, reach: s.halfWidth + 0.8 })), ...bake.elevatedEdgeExits.map((s) => ({ ...s, reach: s.halfWidth + 1 }))];
  const onBoundaryStub = (x: number, z: number): boolean =>
    mapEnds.some(({ x: sx, z: sz, edgeX, edgeZ, reach }) => {
      if (Math.min(Math.abs(x - sx), Math.abs(x - edgeX)) > reach + Math.abs(edgeX - sx) || Math.min(Math.abs(z - sz), Math.abs(z - edgeZ)) > reach + Math.abs(edgeZ - sz)) return false;
      const dx = edgeX - sx;
      const dz = edgeZ - sz;
      const len2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - sx) * dx + (z - sz) * dz) / len2));
      return Math.hypot(sx + dx * t - x, sz + dz * t - z) < reach;
    });

  const total = bake.groundEdges.length + bake.deckEdges.length;
  let done = 0;
  const lay = function* (edges: CityBake['groundEdges'], deck: boolean): Steps<void> {
    for (const e of edges) {
      if (done++ % 8 === 0) yield { part: 'lamps', done: done / total };
      const A = nodes[e.a];
      const B = nodes[e.b];
      const dx = B.x - A.x;
      const dz = B.z - A.z;
      const len = Math.hypot(dx, dz);
      if (len < STEP_M) continue;
      const ux = dx / len;
      const uz = dz / len;
      const ya = A.y ?? 0;
      const yb = B.y ?? 0;
      const ribbon = deck ? looks.deckRibbons.get(e) : undefined;
      const setback = deck ? e.halfWidth + 0.15 : e.halfWidth + KERB_SETBACK_M;
      const spacing = deck ? DECK_LAMP_SPACING_M : LAMP_SPACING_M;
      for (let t = STEP_M * 0.5; t < len; t += STEP_M) {
        for (const side of [1, -1]) {
          // Normal to the left of A->B for side 1.
          const nx = -uz * side;
          const nz = ux * side;
          // On a raised road it stands on the rail, which comes in where the road narrows.
          const onRail = ribbon && ribbonPoint(ribbon, side === 1 ? -1 : 1, t / len, -0.15);
          const x = onRail ? onRail.x : A.x + ux * t + nx * setback;
          const z = onRail ? onRail.z : A.z + uz * t + nz * setback;
          if (Math.abs(x) > limit || Math.abs(z) > limit) continue;
          if (tooClose(x, z, spacing)) continue;
          const y = deck ? ya + (yb - ya) * (t / len) : 0;
          if (onBoundaryStub(x, z)) continue;
          if (!deck) {
            if (onRoad(x, z) || hitsDeck(x, z, 0) || site.getSurfaceAt(x, z) === 'water') continue;
            if (insideSolid(site, x, z)) continue;
          } else {
            if (hitsDeck(x, z, y, e) || (y < 4.2 && onRoad(x, z))) continue;
          }
          // Nor may the arm reach into a raised road, or hang low over one.
          const over = raised.lowestOver(x - nx * LAMP_ARM_M, z - nz * LAMP_ARM_M, 0.5, y + 1);
          if (over !== null && over < y + CLEAR_OF_LAMP_M) continue;
          add({
            x,
            y,
            z,
            headX: x - nx * LAMP_ARM_M,
            headY: y + LAMP_HEIGHT_M,
            headZ: z - nz * LAMP_ARM_M,
            // The post's arm is built along local -z; turn it towards the road (-n).
            yawRad: Math.atan2(nx, nz),
          });
        }
      }
    }
  };
  yield* lay(bake.groundEdges, false);
  yield* lay(bake.deckEdges, true);
  return lamps;
}
