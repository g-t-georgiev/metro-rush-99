import { ECSWorld, System, SystemContext } from '@metro/shared';
import { clamp, mat4, quat, vec3 } from '@metro/sim/engine/math';
import { HelicopterComponent } from '@metro/sim/ecs/components';
import { CAR_LAMPS } from '@metro/sim/game/content/carLamps';
import { MAIN_ROTOR, TAIL_ROTOR } from '../engine/helicopterMesh';
import { beaconState } from '../game/carSignals';
import { wantsLessMotion } from './boostLookSystem';
import { RenderableComponent } from './presentationComponents';

/** Turns of the rotors, rad/s. */
const MAIN_RAD_S = 23;
const TAIL_RAD_S = 41;
/** With reduced motion they turn this much slower, so nothing flickers. */
const CALM = 0.08;
/** It leans this far at `LEAN_AT_MS`. */
const LEAN_RAD = 0.24;
const LEAN_AT_MS = 50;
/** One step of the simulation, s. */
const STEP_SEC = 1 / 60;
const UNIT = { x: 1, y: 1, z: 1 };

/** Places the police helicopter between two steps, leans it the way it flies and turns its rotors. */
export class HelicopterLookSystem extends System {
  public readonly name = 'HelicopterLookSystem';
  public override readonly phase = 'presentation';
  private readonly at = vec3.create();
  private readonly turn = quat.identity();
  private readonly spin = mat4.create();

  public update(world: ECSWorld, ctx: SystemContext): void {
    for (const id of world.query(HelicopterComponent, RenderableComponent)) {
      const h = world.requireComponent(id, HelicopterComponent);
      if (h.phase === 'away') continue;
      const { items } = world.requireComponent(id, RenderableComponent);
      const [body, main, tail] = items;
      const back = (1 - ctx.alpha) * STEP_SEC;
      vec3.set(this.at, h.x - h.vx * back, h.y, h.z - h.vz * back);
      const ahead = -Math.sin(h.headingRad) * h.vx - Math.cos(h.headingRad) * h.vz;
      const aside = Math.cos(h.headingRad) * h.vx - Math.sin(h.headingRad) * h.vz;
      quat.fromEulerYXZ(this.turn, h.headingRad, -clamp(ahead / LEAN_AT_MS, -1, 1) * LEAN_RAD, -clamp(aside / LEAN_AT_MS, -1, 1) * LEAN_RAD);
      mat4.fromPositionQuatScale(body.worldMatrix, this.at, this.turn, UNIT);
      body.beacon = beaconState(ctx.elapsedTime, CAR_LAMPS.beacon);

      const pace = wantsLessMotion() ? CALM : 1;
      quat.fromEulerYXZ(this.turn, (ctx.elapsedTime * MAIN_RAD_S * pace) % (Math.PI * 2), 0, 0);
      mat4.fromPositionQuatScale(this.spin, MAIN_ROTOR, this.turn, UNIT);
      mat4.multiply(main.worldMatrix, body.worldMatrix, this.spin);
      // The small one stands upright and turns about the axle across the tail.
      quat.fromEulerYXZ(this.turn, 0, (ctx.elapsedTime * TAIL_RAD_S * pace) % (Math.PI * 2), Math.PI / 2);
      mat4.fromPositionQuatScale(this.spin, TAIL_ROTOR, this.turn, UNIT);
      mat4.multiply(tail.worldMatrix, body.worldMatrix, this.spin);
      for (const item of items) vec3.copy(item.boundingCenter, this.at);
    }
  }
}
