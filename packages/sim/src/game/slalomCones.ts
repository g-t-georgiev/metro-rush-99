import type { CitySim } from './citySim';
import type { MissionDefinition } from './missions';
import { PropStore } from './propStore';
import { slalomCones } from './slalom';

/** Two for each gate a step may have (`MAX_SLALOM_GATES`). */
const IN_STORE = 48;

/** The city's store of traffic cones, for events with a slalom. */
export class SlalomCones extends PropStore {
  constructor(firstId: number) {
    super('traffic_cone', 'cone', IN_STORE, firstId);
  }
}

/** Sets out the cones a mission needs, those of its later steps too: none may turn up before the player's eyes. */
export function layCones(city: Pick<CitySim, 'cones' | 'propGrid'>, mission: MissionDefinition, later: readonly MissionDefinition[] = []): void {
  city.cones.clear();
  const gates = [mission, ...later].flatMap((m) => m.slalom ?? []);
  if (gates.length > 0) city.cones.setOut(slalomCones(gates));
  city.propGrid.rebuild();
}
