import { AGENT_STEP_HEIGHT, boxWorldDir, type StaticCollider } from '../../engine/physics';
import { isPost } from '../../engine/posts';
import type { CitySim } from '../../game/citySim';
import { HEAD_ROOM_M, lineOfSightClear } from '../../game/roadRoute';

interface Wall {
  box: StaticCollider;
  /** The circle round it: a line that stays out of it never meets the wall. */
  x: number;
  z: number;
  radiusM: number;
}

/**
 * The walls round one car, for many short lines near it: what is too far off or
 * at another height is sorted out once, and every line is held only against
 * walls it can meet. It says just what `lineOfSightClear` says with all of them.
 */
export class WallsAbout {
  private readonly walls: Wall[] = [];
  private count = 0;
  private wheelsY = 0;
  private readonly nearby: StaticCollider[] = [];
  private readonly met: StaticCollider[] = [];
  private readonly middle = { x: 0, z: 0 };

  /** Everything solid but posts within `reachM`, in the way of a car whose wheels are at `wheelsY`. */
  public look(city: CitySim, x: number, z: number, wheelsY: number, reachM: number): void {
    this.count = 0;
    this.wheelsY = wheelsY;
    for (const box of city.spatialGrid.near(x, z, reachM, this.nearby)) {
      if (box.kind !== 'box' || box.max.y <= wheelsY + AGENT_STEP_HEIGHT || box.min.y > wheelsY + HEAD_ROOM_M || isPost(box)) continue;
      const { min, max, turn } = box;
      let [midX, midZ] = [(min.x + max.x) / 2, (min.z + max.z) / 2];
      if (turn) {
        boxWorldDir(turn, midX - turn.cx, midZ - turn.cz, this.middle);
        [midX, midZ] = [turn.cx + this.middle.x, turn.cz + this.middle.z];
      }
      const radiusM = Math.sqrt((max.x - min.x) ** 2 + (max.z - min.z) ** 2) / 2 + 0.01;
      if ((midX - x) ** 2 + (midZ - z) ** 2 > (reachM + radiusM) ** 2) continue;
      const wall = (this.walls[this.count++] ??= { box, x: 0, z: 0, radiusM: 0 });
      [wall.box, wall.x, wall.z, wall.radiusM] = [box, midX, midZ, radiusM];
    }
  }

  /** Whether nothing of it is on a line, which has to lie within the reach. */
  public clear(ax: number, az: number, bx: number, bz: number): boolean {
    const [midX, midZ] = [(ax + bx) / 2, (az + bz) / 2];
    const halfM = Math.sqrt((bx - ax) ** 2 + (bz - az) ** 2) / 2;
    this.met.length = 0;
    for (let i = 0; i < this.count; i++) {
      const { box, x, z, radiusM } = this.walls[i];
      if ((x - midX) ** 2 + (z - midZ) ** 2 <= (radiusM + halfM) ** 2) this.met.push(box);
    }
    return this.met.length === 0 || lineOfSightClear(this.met, ax, az, bx, bz, this.wheelsY, this.wheelsY);
  }
}
