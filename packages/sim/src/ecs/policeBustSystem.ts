import { ECSWorld, System, SystemContext } from '@metro/shared';
import type { PolicePursuitSystem } from './police/policePursuitSystem';
import { ActiveComponent, KinematicBodyComponent, PlayerVehicleComponent, PoliceBrainComponent } from './components';
import { MissionResource } from './resources';

/** A cop on a bridge above, or below one, catches nobody. */
const SAME_LEVEL_M = 2.5;

/**
 * "Busted": a chasing cop beside a player who hardly moves fills
 * the meter, and moving off or getting clear drains it. Full, everyone stops
 * for a moment, then `takeRelease` says to put the player back on the road
 * nearby. A rule to switch on (`enabled`): `bust.inFreeRoam` in the police
 * tuning says whether free roam has it. Events have rules of their own.
 */
export class PoliceBustSystem extends System {
  public readonly name = 'PoliceBustSystem';
  public override readonly phase = 'gameplay' as const;
  /** Whether the police arrest anyone; without it a chase goes on until they lose the player. */
  public enabled: boolean;
  /** Set by whoever runs the world: the player is alone and in no race. */
  public allowed = false;
  private pressedSec = 0;
  private heldSec = 0;
  private release = false;

  constructor(private readonly police: PolicePursuitSystem) {
    super();
    this.enabled = police.tuning.bust.inFreeRoam;
  }

  /** The player has been caught and is held where they are. */
  public get busted(): boolean {
    return this.heldSec > 0;
  }

  /** Seconds left to get away from the cop beside the player; null when no one is close to catching them. */
  public get leftSec(): number | null {
    return this.pressedSec > 0 && !this.busted ? this.police.tuning.bust.holdSec - this.pressedSec : null;
  }

  /** True once, when the time held is up. */
  public takeRelease(): boolean {
    const r = this.release;
    this.release = false;
    return r;
  }

  public clear(): void {
    this.pressedSec = 0;
    this.heldSec = 0;
    this.release = false;
    this.police.arresting = false;
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    this.police.mayArrest = this.enabled && this.allowed && world.getResource(MissionResource)?.manager.eventRunning === false;
    if (!this.police.mayArrest) {
      if (this.pressedSec > 0 || this.busted) this.clear();
      return;
    }
    if (this.busted) {
      this.heldSec = Math.max(0, this.heldSec - ctx.dt);
      if (this.heldSec === 0) {
        this.clear();
        this.release = true;
      }
      return;
    }
    this.pressedSec = Math.max(0, this.pressedSec + (this.copBeside(world) ? ctx.dt : -ctx.dt));
    if (this.pressedSec < this.police.tuning.bust.holdSec) return;
    this.pressedSec = 0;
    this.heldSec = this.police.tuning.bust.showSec;
    this.police.arresting = true;
  }

  private copBeside(world: ECSWorld): boolean {
    const players = world.query(PlayerVehicleComponent);
    if (players.length === 0) return false;
    const { position, velocity } = world.requireComponent(players[0], PlayerVehicleComponent).vehicle;
    if (Math.hypot(velocity.x, velocity.z) > this.police.tuning.bust.speedMs) return false;
    const cops = world.query(PoliceBrainComponent, KinematicBodyComponent, ActiveComponent);
    return cops.some((id) => {
      const brain = world.requireComponent(id, PoliceBrainComponent);
      if (!brain.chasing || !brain.seesPlayer || !world.requireComponent(id, ActiveComponent).active) return false;
      const at = world.requireComponent(id, KinematicBodyComponent).body.position;
      return Math.abs(at.y - position.y) < SAME_LEVEL_M && Math.hypot(at.x - position.x, at.z - position.z) < this.police.tuning.bust.rangeM;
    });
  }
}
