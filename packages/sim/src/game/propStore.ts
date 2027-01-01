import { ContentFormat } from '@metro/content';
import { quat, vec3 } from '../engine/math';
import type { DynamicPropBody, PropKind } from '../engine/physics';
import { GAME_CONTENT } from './content/catalog';

const UP = vec3.create(0, 1, 0);

/** Where one stands. */
export interface PropPose {
  x: number;
  z: number;
  yawRad: number;
}

/** Breakable props of one kind that wait in store until they are set out in the streets. They are among the city's props. */
export class PropStore {
  public readonly size: Readonly<{ widthM: number; depthM: number }>;
  /** All of them, `stored` or out on the street. */
  public readonly props: readonly DynamicPropBody[];

  constructor(prefabId: string, kind: PropKind, count: number, firstId: number) {
    const prefab = GAME_CONTENT.get(ContentFormat.Structure, prefabId);
    if (!prefab?.size || !prefab.breakable) throw new Error(`No breakable prop "${prefabId}" with a size in content/catalog/structures/`);
    const [width, height, depth] = prefab.size;
    const { mass, radius = Math.hypot(width, depth) / 2 } = prefab.breakable;
    this.size = { widthM: width, depthM: depth };
    this.props = Array.from({ length: count }, (_, i): DynamicPropBody => ({
      id: firstId + i,
      kind,
      position: vec3.create(0, height / 2, 0),
      prevPosition: vec3.create(0, height / 2, 0),
      homePosition: vec3.create(0, height / 2, 0),
      rotation: quat.identity(),
      prevRotation: quat.identity(),
      homeRotation: quat.identity(),
      velocity: vec3.create(0, 0, 0),
      angularVelocity: vec3.create(0, 0, 0),
      halfExtents: { x: width / 2, y: height / 2, z: depth / 2 },
      radius,
      mass,
      hitOnce: false,
      jointBroken: false,
      tint: [1, 1, 1, 1],
      stored: true,
    }));
  }

  /** Stands props at these places, as many as are in store. */
  public setOut(poses: readonly PropPose[]): void {
    let i = 0;
    for (const p of this.props) {
      if (i === poses.length) return;
      if (!p.stored) continue;
      const { x, z, yawRad } = poses[i++];
      vec3.set(p.homePosition, x, p.halfExtents.y, z);
      quat.fromAxisAngle(p.homeRotation, UP, yawRad);
      vec3.copy(p.position, p.homePosition);
      vec3.copy(p.prevPosition, p.homePosition);
      quat.copy(p.rotation, p.homeRotation);
      quat.copy(p.prevRotation, p.homeRotation);
      vec3.set(p.velocity, 0, 0, 0);
      vec3.set(p.angularVelocity, 0, 0, 0);
      p.hitOnce = false;
      p.jointBroken = false;
      p.stored = false;
    }
  }

  /** Notes which are out and where, for a rewind; `out` is reused. */
  public keep(out: number[]): void {
    this.props.forEach((p, i) => {
      out[i * 5] = p.stored ? 1 : 0;
      out[i * 5 + 1] = p.homePosition.x;
      out[i * 5 + 2] = p.homePosition.z;
      out[i * 5 + 3] = p.homeRotation.y;
      out[i * 5 + 4] = p.homeRotation.w;
    });
  }

  /** Has them out, and in store, as noted. Where each lies is for the props' own rewind. */
  public putBack(was: readonly number[]): void {
    this.props.forEach((p, i) => {
      p.stored = was[i * 5] === 1;
      p.homePosition.x = was[i * 5 + 1];
      p.homePosition.z = was[i * 5 + 2];
      p.homeRotation.y = was[i * 5 + 3];
      p.homeRotation.w = was[i * 5 + 4];
    });
  }

  /** Takes back those further than `beyondM` from (x, z). */
  public clearFar(x: number, z: number, beyondM: number): void {
    for (const p of this.props) if (!p.stored && Math.hypot(p.position.x - x, p.position.z - z) > beyondM) p.stored = true;
  }

  /** Takes them all back at once, for a fresh start. */
  public clear(): void {
    for (const p of this.props) p.stored = true;
  }
}
