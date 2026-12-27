import { ECSWorld, System, SystemContext } from '@metro/shared';
import type { PolicePursuitSystem } from './police/policePursuitSystem';
import { arrestMeter, arrestResult } from '../game/mission/arrest';
import { PlayerVehicleComponent } from './components';
import { copBeside } from './police/copBeside';
import { MissionResource } from './resources';

/**
 * "Busted": a chasing cop beside a player who hardly moves fills
 * the meter, and moving off or getting clear drains it. Full, everyone stops
 * for a moment, then `takeRelease` says to put the player back on the road
 * nearby. An event has this where its arrest limit says `restart-nearby`, and
 * free roam where `inFreeRoam` (from `bust.inFreeRoam` in the police tuning).
 */
export class PoliceBustSystem extends System {
  public readonly name = 'PoliceBustSystem';
  public override readonly phase = 'gameplay' as const;
  /** Whether the police arrest anyone in free roam; without it a chase goes on until they lose the player. */
  public inFreeRoam: boolean;
  /** Set by whoever runs the world: the player is alone and in no race. */
  public allowed = false;
  private pressedSec = 0;
  private heldSec = 0;
  private release = false;

  constructor(private readonly police: PolicePursuitSystem) {
    super();
    this.inFreeRoam = police.tuning.bust.inFreeRoam;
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
    const manager = world.getResource(MissionResource)?.manager;
    const players = world.query(PlayerVehicleComponent);
    if (!manager || players.length === 0 || !this.allowed || arrestResult(manager, this.inFreeRoam) !== 'restart-nearby') {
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
    const { bust } = this.police.tuning;
    this.pressedSec = arrestMeter(this.pressedSec, copBeside(world, world.requireComponent(players[0], PlayerVehicleComponent).vehicle, bust), ctx.dt);
    if (this.pressedSec < bust.holdSec) return;
    this.pressedSec = 0;
    this.heldSec = bust.showSec;
    this.police.arresting = true;
  }
}
