import type { BoostLook } from '@metro/content';
import { type ECSWorld, System, type SystemContext } from '@metro/shared';
import { PlayerVehicleComponent } from '@metro/sim/ecs/components';
import type { SpeedBlur } from '../engine/postProcess';
import { CameraRigComponent } from './presentationComponents';

/** `amount` (0..1) one frame on, on its way to all or none. */
export function easeBlur(amount: number, on: boolean, dt: number, { inSec, outSec }: { inSec: number; outSec: number }): number {
  return on ? Math.min(1, amount + dt / inSec) : Math.max(0, amount - dt / outSec);
}

/** Some people get sick from it: their system says so. */
export const wantsLessMotion = (): boolean => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** What the player sees of their nitro: a wider view, and a blur at the edges of the picture. */
export class BoostLookSystem extends System {
  public readonly name = 'BoostLookSystem';
  /** It burns, for the eye and the ear. */
  public lit = false;
  private amount = 0;

  constructor(
    private readonly blur: SpeedBlur,
    private readonly look: BoostLook['nitro'],
    private readonly lessMotion: () => boolean = wantsLessMotion,
  ) {
    super();
    const { strength, clear, centerY, samples } = look.blur;
    Object.assign(blur, { amount: 0, strength, clear, centerY, samples });
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const [player] = world.query(PlayerVehicleComponent);
    if (player === undefined) return;
    const { vehicle } = world.requireComponent(player, PlayerVehicleComponent);
    // With the button held on an empty tank it catches for a step now and then: that is no boost.
    this.lit = vehicle.isNitroActive && (this.lit || vehicle.nitro > this.look.relightAt);
    const rig = world.getComponent(player, CameraRigComponent)?.controller;
    if (rig) rig.boosting = this.lit;
    this.amount = easeBlur(this.amount, this.lit && !rig?.isOverridden && !this.lessMotion(), ctx.dt, this.look.blur);
    this.blur.amount = this.amount * this.amount * (3 - 2 * this.amount);
  }
}
