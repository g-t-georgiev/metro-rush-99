import type { CityBake } from '@metro/sim/game/cityBake';

/** Rails stand this far out from the edge of a raised road. */
const RAIL_OUT_M = 0.5;
const CELL_M = 40;

interface Piece {
  /** How far a point is from the piece seen from above, 0 when it is under or on it. */
  distance(x: number, z: number): number;
  height(x: number, z: number): number;
}

/** Finds the raised roads, their junction slabs and rails over or near a spot, whatever their height. */
export class RaisedRoadIndex {
  private readonly cells = new Map<string, Piece[]>();

  constructor(bake: Pick<CityBake, 'roadGraph' | 'deckEdges' | 'deckPads' | 'elevatedEdgeExits'>) {
    const { nodes } = bake.roadGraph;
    for (const e of bake.deckEdges) this.addRoad(nodes[e.a], nodes[e.b], e.halfWidth);
    for (const [id, pad] of bake.deckPads) {
      const at = nodes[id];
      const corners = pad.map((p) => ({ x: at.x + p.x, z: at.z + p.z }));
      this.add(corners, 0, { distance: (x, z) => Math.max(0, outlineDistance(corners, x, z) - RAIL_OUT_M), height: () => at.y ?? 0 });
    }
    // Where a raised road runs on past the map's edge.
    for (const x of bake.elevatedEdgeExits) this.addRoad({ x: x.x, z: x.z, y: x.y }, { x: x.edgeX, z: x.edgeZ, y: x.y }, x.halfWidth);
  }

  /** The height of the lowest one over `above` with anything within `radius` of the spot, or null when there is none. */
  lowestOver(x: number, z: number, radius: number, above = -Infinity): number | null {
    let lowest: number | null = null;
    const reach = (v: number, d: number): number => Math.floor((v + d) / CELL_M);
    for (let i = reach(x, -radius); i <= reach(x, radius); i++) {
      for (let j = reach(z, -radius); j <= reach(z, radius); j++) {
        for (const p of this.cells.get(`${i},${j}`) ?? []) {
          if (p.distance(x, z) >= radius) continue;
          const y = p.height(x, z);
          if (y > above && (lowest === null || y < lowest)) lowest = y;
        }
      }
    }
    return lowest;
  }

  private addRoad(a: { x: number; z: number; y?: number }, b: { x: number; z: number; y?: number }, halfWidth: number): void {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz || 1;
    const along = (x: number, z: number): number => Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / len2));
    this.add([a, b], halfWidth, {
      distance: (x, z) => {
        const t = along(x, z);
        return Math.max(0, Math.hypot(a.x + dx * t - x, a.z + dz * t - z) - halfWidth - RAIL_OUT_M);
      },
      height: (x, z) => (a.y ?? 0) + ((b.y ?? 0) - (a.y ?? 0)) * along(x, z),
    });
  }

  private add(points: ReadonlyArray<{ x: number; z: number }>, halfWidth: number, piece: Piece): void {
    const pad = halfWidth + RAIL_OUT_M;
    const xs = points.map((p) => p.x);
    const zs = points.map((p) => p.z);
    for (let i = Math.floor((Math.min(...xs) - pad) / CELL_M); i <= Math.floor((Math.max(...xs) + pad) / CELL_M); i++) {
      for (let j = Math.floor((Math.min(...zs) - pad) / CELL_M); j <= Math.floor((Math.max(...zs) + pad) / CELL_M); j++) {
        const key = `${i},${j}`;
        const cell = this.cells.get(key);
        if (cell) cell.push(piece);
        else this.cells.set(key, [piece]);
      }
    }
  }
}

/** From a point to an outline's nearest side, 0 inside it. */
function outlineDistance(corners: ReadonlyArray<{ x: number; z: number }>, x: number, z: number): number {
  let inside = false;
  let best = Infinity;
  for (let i = 0, j = corners.length - 1; i < corners.length; j = i++) {
    const p = corners[i];
    const q = corners[j];
    if (p.z > z !== q.z > z && x < ((q.x - p.x) * (z - p.z)) / (q.z - p.z) + p.x) inside = !inside;
    const dx = q.x - p.x;
    const dz = q.z - p.z;
    const t = Math.max(0, Math.min(1, ((x - p.x) * dx + (z - p.z) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(p.x + dx * t - x, p.z + dz * t - z));
  }
  return inside ? 0 : best;
}
