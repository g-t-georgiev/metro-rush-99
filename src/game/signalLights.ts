import { mat4, quat, type Vec3, vec3 } from '@metro/sim/engine/math';
import { type RGBA, type SignalHead, SIGNAL_LAMP_OUT_M } from '@metro/sim/game/cityBake';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import { type SignalLight, signalLight } from '@metro/sim/game/trafficRules';
import { createBoxMesh, createCylinderMesh, type MeshData, mergePlacedMeshes } from '../engine/mesh';
import type { InstancedMeshBatch, WebGL2Renderer } from '../engine/renderer';
import type { RaisedRoadIndex } from './raisedRoads';
import { signalMastScale } from './signalMasts';

/*
 * The traffic lights as drawn: posts with an arm over the road and the lamps
 * that are lit. A city has thousands, each drawn again for the shadows and the
 * mirror, so only those round the camera are whole; further off only the lamp
 * over the road is left, and past that nothing.
 */

const { drawn: DRAWN } = STREET_RULES.signals;

const LAMP_TINT: Record<SignalLight, RGBA> = {
  red: [3.6, 0.32, 0.25, 1],
  amber: [3.4, 2.1, 0.22, 1],
  green: [0.3, 3.2, 0.95, 1],
};
const WALK_TINT: RGBA = [2.4, 2.8, 3.0, 1];
const DONT_WALK_TINT: RGBA = [3.1, 0.88, 0.14, 1];
const WHITE: RGBA = [1, 1, 1, 1];
const ARM_LAMP_Y: Record<SignalLight, number> = { red: 5.78, amber: 5.35, green: 4.92 };
const POST_LAMP_Y: Record<SignalLight, number> = { red: 4.0, amber: 3.65, green: 3.3 };

/** `side` is 1 on the drivers' right, -1 on their left: the arm always reaches over the road. */
const createSignalPostMesh = (side: 1 | -1): MeshData =>
  mergePlacedMeshes([
    // Cast base flange
    { mesh: createBoxMesh(0.42, 0.18, 0.42, [0.22, 0.24, 0.27]), x: 0, y: 0.09, z: 0 },
    // Upright pole
    { mesh: createCylinderMesh(0.11, 0.14, 6.1, 8, [0.22, 0.24, 0.27]), x: 0, y: 3.1, z: 0 },
    // Pedestrian crosswalk call box
    { mesh: createBoxMesh(0.24, 0.48, 0.22, [0.85, 0.72, 0.15]), x: 0, y: 1.45, z: 0.16 },
    // Pedestrian WALK / DON'T WALK head housing
    { mesh: createBoxMesh(0.28, 0.34, 0.22, [0.09, 0.1, 0.12]), x: 0, y: 2.38, z: 0.18 },
    // Overhead cantilever mast arm reaching out over the roadway along local -x
    { mesh: createBoxMesh(4.2, 0.15, 0.15, [0.24, 0.26, 0.3]), x: -2.0 * side, y: 6.05, z: 0 },
    // Diagonal truss gusset
    { mesh: createBoxMesh(0.9, 0.12, 0.12, [0.22, 0.24, 0.27]), x: -0.45 * side, y: 5.75, z: 0 },
    // Primary cantilever signal housing & visors
    { mesh: createBoxMesh(0.54, 1.42, 0.42, [0.09, 0.09, 0.11]), x: -SIGNAL_LAMP_OUT_M * side, y: 5.35, z: 0.04 },
    { mesh: createBoxMesh(0.52, 0.12, 0.26, [0.06, 0.06, 0.08]), x: -SIGNAL_LAMP_OUT_M * side, y: 5.98, z: 0.28 },
    { mesh: createBoxMesh(0.52, 0.12, 0.26, [0.06, 0.06, 0.08]), x: -SIGNAL_LAMP_OUT_M * side, y: 5.55, z: 0.28 },
    { mesh: createBoxMesh(0.52, 0.12, 0.26, [0.06, 0.06, 0.08]), x: -SIGNAL_LAMP_OUT_M * side, y: 5.12, z: 0.28 },
    // Secondary pole-mounted signal housing & visors
    { mesh: createBoxMesh(0.46, 1.16, 0.34, [0.09, 0.09, 0.11]), x: 0, y: 3.65, z: 0.22 },
    { mesh: createBoxMesh(0.44, 0.1, 0.22, [0.06, 0.06, 0.08]), x: 0, y: 4.18, z: 0.42 },
    { mesh: createBoxMesh(0.44, 0.1, 0.22, [0.06, 0.06, 0.08]), x: 0, y: 3.83, z: 0.42 },
    { mesh: createBoxMesh(0.44, 0.1, 0.22, [0.06, 0.06, 0.08]), x: 0, y: 3.48, z: 0.42 },
  ]);

/** Which lights to draw whole and of which only the lamp, as seen from `eye`; all of them whole without one. */
export function pickLights(heads: readonly Readonly<{ x: number; z: number }>[], eye?: Readonly<{ x: number; z: number }>): { whole: number[]; lampOnly: number[] } {
  const whole: number[] = [];
  const lampOnly: number[] = [];
  heads.forEach((h, i) => {
    const m = eye ? Math.hypot(h.x - eye.x, h.z - eye.z) : 0;
    if (m < DRAWN.wholeM) whole.push(i);
    else if (m < DRAWN.lampM) lampOnly.push(i);
  });
  return { whole, lampOnly };
}

export class SignalLights {
  public readonly batches: InstancedMeshBatch[];
  /** How tall each is drawn, to stay below a road over it. */
  private readonly tall: number[];
  private readonly shown: (SignalLight | null)[];
  private readonly lamps: InstancedMeshBatch;
  private picked: { whole: number[]; lampOnly: number[] } = { whole: [], lampOnly: [] };
  /** Where the camera was then; null: every light is drawn. */
  private pickedAt: { x: number; z: number } | null = null;
  private pickedOnce = false;
  private readonly matrix = mat4.create();
  private readonly turn = quat.identity();
  private readonly at = vec3.create();
  private readonly size = vec3.create(1, 1, 1);

  constructor(
    private readonly renderer: WebGL2Renderer,
    white: WebGLTexture,
    private readonly heads: readonly SignalHead[],
    raised: RaisedRoadIndex,
  ) {
    this.tall = heads.map((h) => signalMastScale(h, raised));
    this.shown = heads.map(() => null);
    const posts = ([1, -1] as const).map((side) => renderer.createInstancedBatch(renderer.uploadMesh(createSignalPostMesh(side)), white, Math.max(1, heads.filter((h) => (h.left ? -1 : 1) === side).length)));
    this.lamps = renderer.createInstancedBatch(renderer.uploadMesh(createBoxMesh(1, 1, 1, [1, 1, 1])), white, Math.max(1, heads.length * 3));
    this.lamps.castShadow = false;
    this.lamps.emissive = 0.9;
    this.batches = [...posts, this.lamps];
    this.update(0);
  }

  /** Shows the lights as they are at `elapsedTime`, near `eye` if there is one. */
  public update(elapsedTime: number, eye?: Readonly<Vec3>): void {
    const moved = !this.pickedOnce || (eye ? !this.pickedAt || Math.hypot(eye.x - this.pickedAt.x, eye.z - this.pickedAt.z) > DRAWN.againM : this.pickedAt !== null);
    if (moved) {
      this.pickedOnce = true;
      this.pickedAt = eye ? { x: eye.x, z: eye.z } : null;
      this.picked = pickLights(this.heads, eye);
      this.placePosts();
    }
    let changed = moved;
    for (const list of [this.picked.whole, this.picked.lampOnly]) {
      for (const i of list) {
        const light = signalLight(this.heads[i].node, this.heads[i].from, elapsedTime);
        if (light === this.shown[i]) continue;
        this.shown[i] = light;
        changed = true;
      }
    }
    if (changed) this.placeLamps();
  }

  private placePosts(): void {
    const counts = [0, 0];
    for (const i of this.picked.whole) {
      const h = this.heads[i];
      const side = h.left ? 1 : 0;
      quat.fromEulerYXZ(this.turn, h.yawRad ?? 0, 0, 0);
      vec3.set(this.at, h.x, 0, h.z);
      vec3.set(this.size, 1, this.tall[i], 1);
      mat4.fromPositionQuatScale(this.matrix, this.at, this.turn, this.size);
      this.renderer.setInstanceTransform(this.batches[side], counts[side]++, this.matrix, WHITE);
    }
    counts.forEach((n, side) => this.renderer.uploadInstancedBatch(this.batches[side], n));
  }

  private placeLamps(): void {
    let k = 0;
    /** A lamp in the light's own frame: `x` along the arm, `z` toward the drivers. */
    const lamp = (i: number, x: number, y: number, z: number, w: number, h: number, d: number, tint: RGBA): void => {
      const head = this.heads[i];
      const yaw = head.yawRad ?? 0;
      const [cos, sin] = [Math.cos(yaw), Math.sin(yaw)];
      vec3.set(this.at, head.x + x * cos + z * sin, y * this.tall[i], head.z - x * sin + z * cos);
      vec3.set(this.size, w, h, d);
      quat.fromEulerYXZ(this.turn, yaw, 0, 0);
      mat4.fromPositionQuatScale(this.matrix, this.at, this.turn, this.size);
      this.renderer.setInstanceTransform(this.lamps, k++, this.matrix, tint);
    };
    const overRoad = (i: number, light: SignalLight): void => lamp(i, this.heads[i].left ? SIGNAL_LAMP_OUT_M : -SIGNAL_LAMP_OUT_M, ARM_LAMP_Y[light], 0.26, 0.34, 0.32, 0.14, LAMP_TINT[light]);
    for (const i of this.picked.whole) {
      const light = this.shown[i] ?? 'red';
      overRoad(i, light);
      lamp(i, 0, POST_LAMP_Y[light], 0.4, 0.28, 0.26, 0.12, LAMP_TINT[light]);
      // People may walk while the traffic stands.
      lamp(i, 0, 2.38, 0.295, 0.2, 0.24, 0.06, light === 'red' ? WALK_TINT : DONT_WALK_TINT);
    }
    for (const i of this.picked.lampOnly) overRoad(i, this.shown[i] ?? 'red');
    this.renderer.uploadInstancedBatch(this.lamps, k);
  }
}
