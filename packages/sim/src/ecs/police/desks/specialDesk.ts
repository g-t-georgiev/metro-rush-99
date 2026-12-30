import { atHeat } from '@metro/content';
import type { ECSWorld, EntityId } from '@metro/shared';
import { PoliceBrainComponent } from '../../components';
import { type PoliceState, reserveUnit } from '../policeState';

/** Decides which special car a hot chase brings next, and when one may go home. `PoliceReserveSystem` puts them on the street and takes them off again. */
export class SpecialDesk {
  constructor(private readonly state: PoliceState) {}

  /** Whether one has nothing left to do here. */
  public isDone(brain: Readonly<PoliceBrainComponent>): boolean {
    if (brain.wrecked) return brain.wreckedSec >= this.state.tuning.wreck.staySec;
    return !brain.chasing && !brain.roadblock && brain.searchTimer <= 0;
  }

  /** The next of those `waiting`, with so many of each kind `out` already; undefined when none is due. How many hunt in an `escape` is up to its mission. */
  public next(world: ECSWorld, waiting: readonly EntityId[], out: ReadonlyMap<string, number>, escape: boolean): EntityId | undefined {
    const { state: s } = this;
    // Only for a player whom a cop sees.
    if (waiting.length === 0 || !s.anyChasing || s.searching || s.arresting || escape) return undefined;
    // One of each kind before the second of any.
    const count = (w: EntityId) => out.get(world.requireComponent(w, PoliceBrainComponent).reserve) ?? 0;
    return [...waiting].sort((a, b) => count(a) - count(b)).find((w) => {
      const unit = reserveUnit(s, world.requireComponent(w, PoliceBrainComponent));
      return unit !== undefined && (out.get(unit.prefab) ?? 0) < atHeat(unit.cars, s.heatLevel);
    });
  }
}
