import { flatLength } from '../engine/math';
import { MISSION_RULES } from '../game/content/missionRules';
import { closesStreets } from '../game/mission/blocks';
import { ECSWorld, System, SystemContext } from '@metro/shared';
import { PlayerVehicleComponent } from './components';
import { CityResource, MissionResource } from './resources';

/** When an event's result leaves the screen: shown this long, and the player this far on. */
export const RESULT_NOTE = MISSION_RULES.resultNote;

/** An event's cones are taken away behind the player's back, this far off, m. */
const CONES_GONE_M = 200;

/**
 * Takes the player from an event back into free roam. The moment one is won or
 * lost its closed streets open; its result stays until they have driven off.
 * What else differs in free roam reads `MissionManager.eventRunning` itself.
 */
export class FreeRoamSystem extends System {
  public readonly name = 'FreeRoamSystem';
  public override readonly phase = 'gameplay' as const;
  /** Set by whoever runs the world while the end of the event is not the player's own: an online race or a time trial. */
  public held = false;
  private shownSec = 0;
  private endX = 0;
  private endZ = 0;

  public update(world: ECSWorld, ctx: SystemContext): void {
    const manager = world.getResource(MissionResource)?.manager;
    const city = world.getResource(CityResource)?.city;
    const players = world.query(PlayerVehicleComponent);
    if (!manager || !city || players.length === 0 || this.held) return;
    city.setCircuitMode(manager.eventRunning && closesStreets(manager.getCurrentMission()));

    const { position } = world.requireComponent(players[0], PlayerVehicleComponent).vehicle;
    // An event's cones go once nobody is near enough to see them do so.
    if (!manager.eventRunning) city.cones?.clearFar(position.x, position.z, CONES_GONE_M);
    if (!manager.resultShown) {
      this.shownSec = 0;
      return;
    }
    if (this.shownSec === 0) {
      this.endX = position.x;
      this.endZ = position.z;
    }
    this.shownSec += ctx.dt;
    if (this.shownSec >= RESULT_NOTE.minSec && flatLength(position.x - this.endX, position.z - this.endZ) >= RESULT_NOTE.driveOffM) manager.enterFreeRoam();
  }
}
