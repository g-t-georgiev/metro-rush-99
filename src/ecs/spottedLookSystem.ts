import type { SpottedLook } from '@metro/content';
import { type ECSWorld, type EntityId, System, type SystemContext } from '@metro/shared';
import { KinematicBodyComponent, PlayerVehicleComponent, TransformComponent } from '@metro/sim/ecs/components';
import { wantsLessMotion } from './boostLookSystem';
import { CameraRigComponent } from './presentationComponents';

const smooth = (t: number): number => t * t * (3 - 2 * t);

/** How far the view is on its way to the police car, 0..1, `sec` seconds after it spotted the player. */
export function spottedAmount(sec: number, { inSec, holdSec, outSec }: Pick<SpottedLook, 'inSec' | 'holdSec' | 'outSec'>): number {
  if (sec < inSec) return smooth(Math.max(0, sec) / inSec);
  return smooth(1 - Math.min(1, Math.max(0, sec - inSec - holdSec) / outSec));
}

/** A glance of under a second at another car, while the player drives on: a police car that has just spotted them, a rival they have just picked. */
export class SpottedLookSystem extends System {
  public readonly name = 'SpottedLookSystem';
  private car: EntityId | null = null;
  private look: Readonly<SpottedLook> | null = null;
  private sec = 0;

  constructor(private readonly lessMotion: () => boolean = wantsLessMotion) {
    super();
  }

  public glanceAt(car: EntityId, look: Readonly<SpottedLook>): void {
    if (this.lessMotion()) return;
    this.car = car;
    this.look = look;
    this.sec = 0;
  }

  /** Ends it at once: time runs back, a replay starts. */
  public stop(): void {
    this.car = null;
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const [player] = world.query(PlayerVehicleComponent);
    const rig = player === undefined ? undefined : world.getComponent(player, CameraRigComponent)?.controller;
    if (!rig) return;
    const { look } = this;
    this.sec += ctx.dt;
    const at = this.car === null ? undefined : (world.getComponent(this.car, KinematicBodyComponent)?.body ?? world.getComponent(this.car, TransformComponent))?.position;
    if (!at || !look || this.sec >= look.inSec + look.holdSec + look.outSec) {
      this.car = null;
      rig.glance = null;
      return;
    }
    rig.glance = { x: at.x, z: at.z, amount: spottedAmount(this.sec, look), zoomDeg: look.zoomDeg, turnDeg: look.turnDeg, besideDeg: look.besideDeg };
  }
}
