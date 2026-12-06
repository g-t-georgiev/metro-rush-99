import { MAX_SCENE_LIGHTS } from './sceneShader';

/** Below this cone value a light shines all round (a lamp, a beacon) rather than as a spot. */
export const OMNI_LIGHT = -2;

/**
 * The night's lights for one frame (roadmap 4.2). Systems offer every light
 * that could matter (street lamps, headlights, police beacons); the set keeps
 * the ones nearest the camera, up to the shader's limit, with reserved slots
 * first (the player's own headlights are always lit).
 */
export class SceneLightSet {
  /** xyz + reach, rgb x intensity + unused, direction xyz + cone cos, per light, as the shader reads them. */
  public readonly positions = new Float32Array(MAX_SCENE_LIGHTS * 4);
  public readonly colors = new Float32Array(MAX_SCENE_LIGHTS * 4);
  public readonly directions = new Float32Array(MAX_SCENE_LIGHTS * 4);
  public count = 0;
  /** How many slots the frame may use (the quality setting lowers it). */
  public limit = MAX_SCENE_LIGHTS;

  private reserved = 0;
  /** Distance² from the focus of each candidate slot, for replacing the farthest. */
  private readonly dist2 = new Float64Array(MAX_SCENE_LIGHTS);
  private fx = 0;
  private fy = 0;
  private fz = 0;

  /** Start a frame: lights are ranked by distance from (x, y, z), usually the camera. */
  public begin(x: number, y: number, z: number): void {
    this.count = 0;
    this.reserved = 0;
    this.fx = x;
    this.fy = y;
    this.fz = z;
  }

  /** A light that always gets a slot (call before any `offer`). */
  public reserve(
    x: number, y: number, z: number, reach: number,
    r: number, g: number, b: number,
    dx = 0, dy = -1, dz = 0, cone = OMNI_LIGHT,
  ): void {
    if (this.count >= this.limit) return;
    this.write(this.count, x, y, z, reach, r, g, b, dx, dy, dz, cone);
    this.dist2[this.count] = -1;
    this.count++;
    this.reserved = this.count;
  }

  /** A light that gets a slot if it is among the nearest. Returns whether it was kept. */
  public offer(
    x: number, y: number, z: number, reach: number,
    r: number, g: number, b: number,
    dx = 0, dy = -1, dz = 0, cone = OMNI_LIGHT,
  ): boolean {
    const ddx = x - this.fx;
    const ddy = y - this.fy;
    const ddz = z - this.fz;
    // Ranked by its nearest edge: a wide light a little further off still counts.
    const edge = Math.max(0, Math.hypot(ddx, ddy, ddz) - reach * 0.5);
    const d2 = edge * edge;
    let slot: number;
    if (this.count < this.limit) {
      slot = this.count++;
    } else {
      // Replace the farthest unreserved light, if this one is nearer.
      slot = -1;
      let worst = d2;
      for (let i = this.reserved; i < this.count; i++) {
        if (this.dist2[i] > worst) {
          worst = this.dist2[i];
          slot = i;
        }
      }
      if (slot < 0) return false;
    }
    this.dist2[slot] = d2;
    this.write(slot, x, y, z, reach, r, g, b, dx, dy, dz, cone);
    return true;
  }

  private write(
    i: number, x: number, y: number, z: number, reach: number,
    r: number, g: number, b: number, dx: number, dy: number, dz: number, cone: number,
  ): void {
    const o = i * 4;
    this.positions[o] = x;
    this.positions[o + 1] = y;
    this.positions[o + 2] = z;
    this.positions[o + 3] = reach;
    this.colors[o] = r;
    this.colors[o + 1] = g;
    this.colors[o + 2] = b;
    this.colors[o + 3] = 1;
    const len = Math.hypot(dx, dy, dz) || 1;
    this.directions[o] = dx / len;
    this.directions[o + 1] = dy / len;
    this.directions[o + 2] = dz / len;
    this.directions[o + 3] = cone;
  }
}
