import type { BoostLook } from '@metro/content';
import { type ECSWorld, System, type SystemContext } from '@metro/shared';
import { PlayerVehicleComponent, SlipstreamComponent } from '@metro/sim/ecs/components';
import type { SpeedBlur } from '../engine/postProcess';
import { CameraRigComponent } from './presentationComponents';

/** `amount` (0..1) one frame on, on its way to all or none. */
export function easeBlur(amount: number, on: boolean, dt: number, { inSec, outSec }: { inSec: number; outSec: number }): number {
  return on ? Math.min(1, amount + dt / inSec) : Math.max(0, amount - dt / outSec);
}

/** Some people get sick from it: their system says so. */
export const wantsLessMotion = (): boolean => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** What the player sees of their nitro, and less of it of a slipstream: a wider view, and a blur at the edges of the picture. */
export class BoostLookSystem extends System {
  public readonly name = 'BoostLookSystem';
  /** It burns, for the eye and the ear. */
  public lit = false;
  /** How much a car ahead pulls the player along, 0..1. */
  public tow = 0;
  private amount = 0;

  constructor(
    private readonly blur: SpeedBlur,
    private readonly look: Pick<BoostLook, 'nitro' | 'slipstream'>,
    private readonly lessMotion: () => boolean = wantsLessMotion,
  ) {
    super();
    const { strength, clear, centerY, samples } = look.nitro.blur;
    Object.assign(blur, { amount: 0, strength, clear, centerY, samples });
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const [player] = world.query(PlayerVehicleComponent);
    if (player === undefined) return;
    const { vehicle } = world.requireComponent(player, PlayerVehicleComponent);
    // With the button held on an empty tank it catches for a step now and then: that is no boost.
    this.lit = vehicle.isNitroActive && (this.lit || vehicle.nitro > this.look.nitro.relightAt);
    const rig = world.getComponent(player, CameraRigComponent)?.controller;
    this.tow = world.getComponent(player, SlipstreamComponent)?.tow ?? 0;
    if (rig) {
      rig.boosting = this.lit;
      rig.tow = this.tow;
    }
    const blurs = !rig?.isOverridden && !this.lessMotion();
    this.amount = easeBlur(this.amount, this.lit && blurs, ctx.dt, this.look.nitro.blur);
    this.blur.amount = Math.max(this.amount * this.amount * (3 - 2 * this.amount), blurs ? this.tow * this.look.slipstream.blur : 0);
  }
}
