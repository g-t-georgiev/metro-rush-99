import { describe, expect, test } from 'bun:test';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { laneSteps } from '../scripts/levels/laneSteps';

/** Places where two ramps leave a junction too steeply, one over the other, for their lanes to be level: 137 and 300 before the ramps were levelled, 9 and 22 before every slab edge got its wedge, 4 and 9 before wedges ran out at their ends. */
const LEFT: Record<string, number> = { midtown: 0, chicago: 0 };

describe('ledges where raised roads meet', () => {
  for (const id of ['midtown', 'chicago']) {
    test(`a lane through a raised junction in ${id} has no step in it`, () => {
      const { ledges, ways } = laneSteps(bakeLevel(getLevel(id), GAME_CONTENT));
      expect(ways).toBeGreaterThan(900);
      expect(ledges.length, ledges.map((l) => `${l.step.toFixed(2)} m at (${Math.round(l.x)}, ${Math.round(l.z)})`).join(', ')).toBeLessThanOrEqual(LEFT[id]);
    }, 20_000);
  }
});
