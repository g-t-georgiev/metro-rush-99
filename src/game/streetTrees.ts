import type { StaticBoxCollider, SurfaceType } from '@metro/sim/engine/physics';
import { BoxGrid } from '@metro/sim/game/boxGrid';
import type { CityBake } from '@metro/sim/game/cityBake';
import { onShortcut } from '@metro/sim/game/shortcuts';
import { RaisedRoadIndex } from './raisedRoads';

/** A palm or a round tree on the sidewalk (visual only). */
export interface StreetTree {
  x: number;
  z: number;
  yaw: number;
  scale: number;
  palm: boolean;
  /** Varies the colours from tree to tree. */
  seed: number;
}

/** How far the leaves reach from the trunk at scale 1 (the meshes in `cityBuilder.ts`). */
export const PALM_CROWN_M = 2.45;
export const CANOPY_CROWN_M = 2.2;
export const crownRadius = (t: Pick<StreetTree, 'palm' | 'scale'>): number => (t.palm ? PALM_CROWN_M : CANOPY_CROWN_M) * t.scale;

/** Trees keep this far off a wall. */
const WALL_PAD_M = 1.3;
/** A trunk keeps this far off a way across open ground. */
const TRUNK_M = 0.5;
/** None within this distance of a street's ends. */
const END_CLEAR_M = 18;

/** Whether a point is in a box collider, or within `pad` of it. */
export function inBox(grid: BoxGrid, x: number, z: number, pad: number): boolean {
  for (const b of grid.near(x, z)) {
    let px = x;
    let pz = z;
    if (b.turn) {
      const dx = x - b.turn.cx;
      const dz = z - b.turn.cz;
      px = dx * b.turn.cos - dz * b.turn.sin + b.turn.cx;
      pz = dx * b.turn.sin + dz * b.turn.cos + b.turn.cz;
    }
    if (px >= b.min.x - pad && px <= b.max.x + pad && pz >= b.min.z - pad && pz <= b.max.z + pad) return true;
  }
  return false;
}

/** The boxes that street dressing keeps clear of. */
export const wallGrid = (bake: CityBake): BoxGrid =>
  new BoxGrid(bake.walls.list().filter((c): c is StaticBoxCollider => c.kind === 'box' && c.max.y > 2.5), WALL_PAD_M);

/**
 * Trees along one side of every street with a sidewalk: none on a road, in
 * water, by a wall, on a shortcut, or with any of its leaves under or in a raised road,
 * however high that is.
 */
export function placeStreetTrees(
  bake: CityBake,
  getSurfaceAt: (x: number, z: number) => SurfaceType,
  walls: BoxGrid = wallGrid(bake),
  raised: RaisedRoadIndex = new RaisedRoadIndex(bake),
): StreetTree[] {
  const trees: StreetTree[] = [];
  const palmCity = bake.levelId === 'midtown';
  const { nodes } = bake.roadGraph;
  const limit = bake.halfExtent - 8;
  bake.sidewalkEdges.forEach((e, i) => {
    const a = nodes[e.a];
    const b = nodes[e.b];
    if ((a.y ?? 0) > 0.3 || (b.y ?? 0) > 0.3) return;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 34) return;
    const ux = (b.x - a.x) / len;
    const uz = (b.z - a.z) / len;
    const off = Math.max(2.5, e.halfWidth - 1.1) * (i % 2 === 0 ? 1 : -1);
    for (let s = END_CLEAR_M; s < len - END_CLEAR_M; s += palmCity ? 44 : 48) {
      const x = a.x + ux * s - uz * off;
      const z = a.z + uz * s + ux * off;
      if (Math.abs(x) > limit || Math.abs(z) > limit) continue;
      const surface = getSurfaceAt(x, z);
      if (surface === 'asphalt' || surface === 'water' || inBox(walls, x, z, WALL_PAD_M)) continue;
      const seed = Math.abs(Math.round(x * 3.1 + z * 5.7));
      const tree = { x, z, yaw: (seed % 6) * 1.05, scale: 0.88 + (seed % 5) * 0.07, palm: palmCity && seed % 5 !== 0, seed };
      if (!onShortcut(bake.shortcuts, x, z, TRUNK_M) && raised.lowestOver(x, z, crownRadius(tree)) === null) trees.push(tree);
    }
  });
  return trees;
}
