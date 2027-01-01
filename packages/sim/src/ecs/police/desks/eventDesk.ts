import type { ECSWorld, EntityId } from '@metro/shared';
import { clamp } from '../../../engine/math';
import { DEFAULT_ESCAPE_COPS } from '../../../game/missions';
import { KinematicBodyComponent, PoliceBrainComponent, RouteFollowerComponent, SteeringComponent } from '../../components';
import type { PoliceControlRoom } from '../policeControlRoom';
import type { PoliceState } from '../policeState';

/** Decides how many cars are on duty, and what an event that starts asks of them: everyone off the last chase, and so many for an escape. */
export class EventDesk {
  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {}

  /** How many of the `usual` cars are out; the first ones of the list are. */
  public onDuty(usual: number): number {
    const { step, tuning, density } = this.state;
    return Math.max(step.escapeCops, step.hunt ? tuning.hunt.cars : 0, Math.round(usual * clamp(density, 0, 1)));
  }

  /** Calls everyone off, wrecks repaired. */
  public clear(world: ECSWorld): void {
    for (const id of units(world)) {
      const p = world.requireComponent(id, PoliceBrainComponent);
      this.control.release(world, id, 'event');
      p.heatTimer = 0;
      p.searchTimer = 0;
      p.offRoute = true;
      p.route.length = 0;
      if (!p.wrecked) continue;
      p.wrecked = false;
      world.requireComponent(id, KinematicBodyComponent).vehicle?.repairAll();
    }
  }

  /**
   * Plans an escape, or none, and gives its cops. They wait behind the start
   * line; one that begins `onRoad` has them come from streets around, told
   * for a while where the player is.
   */
  public planEscape(world: ECSWorld, goal: Readonly<{ cops?: number }> | null, onRoad = false): readonly EntityId[] {
    const cops = goal ? units(world).slice(0, goal.cops ?? DEFAULT_ESCAPE_COPS) : [];
    this.state.escape = goal ? { copCount: cops.length, started: false, toldSec: onRoad ? this.state.tuning.escape.onRoad.toldSec : 0 } : null;
    return cops;
  }

  /** The player is off: all cops of the escape after them at once. */
  public startEscape(world: ECSWorld): void {
    const { escape, cops, escapeCops } = this.state.step;
    if (!escape || escape.started) return;
    escape.started = true;
    for (let i = 0; i < escapeCops; i++) this.control.backup.joinEscape(world, cops[i]);
  }
}

const units = (world: ECSWorld): readonly EntityId[] => world.query(PoliceBrainComponent, RouteFollowerComponent, KinematicBodyComponent, SteeringComponent);
