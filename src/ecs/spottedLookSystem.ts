import type { SpottedLook } from '@metro/content';
import { type ECSWorld, type EntityId, System, type SystemContext } from '@metro/shared';
import { KinematicBodyComponent, PlayerVehicleComponent } from '@metro/sim/ecs/components';
import { wantsLessMotion } from './boostLookSystem';
import { CameraRigComponent } from './presentationComponents';

const smooth = (t: number): number => t * t * (3 - 2 * t);

/** How far the view is on its way to the police car, 0..1, `sec` seconds after it spotted the player. */
export function spottedAmount(sec: number, { inSec, holdSec, outSec }: Pick<SpottedLook, 'inSec' | 'holdSec' | 'outSec'>): number {
  if (sec < inSec) return smooth(Math.max(0, sec) / inSec);
  return smooth(1 - Math.min(1, Math.max(0, sec - inSec - holdSec) / outSec));
}

/** A glance of under a second at the police car that has just spotted the player, who drives on meanwhile. */
export class SpottedLookSystem extends System {
  public readonly name = 'SpottedLookSystem';
  private cop: EntityId | null = null;
  private sec = 0;

  constructor(
    private readonly look: Readonly<SpottedLook>,
    private readonly lessMotion: () => boolean = wantsLessMotion,
  ) {
    super();
  }

  public glanceAt(cop: EntityId): void {
    if (this.lessMotion()) return;
    this.cop = cop;
    this.sec = 0;
  }

  /** Ends it at once: time runs back, a replay starts. */
  public stop(): void {
    this.cop = null;
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const [player] = world.query(PlayerVehicleComponent);
    const rig = player === undefined ? undefined : world.getComponent(player, CameraRigComponent)?.controller;
    if (!rig) return;
    const { look } = this;
    this.sec += ctx.dt;
    const at = this.cop === null ? undefined : world.getComponent(this.cop, KinematicBodyComponent)?.body.position;
    if (!at || this.sec >= look.inSec + look.holdSec + look.outSec) {
      this.cop = null;
      rig.glance = null;
      return;
    }
    rig.glance = { x: at.x, z: at.z, amount: spottedAmount(this.sec, look), zoomDeg: look.zoomDeg, turnDeg: look.turnDeg, besideDeg: look.besideDeg };
  }
}
