import { describe, expect, test } from 'bun:test';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import { pickLights } from '../src/game/signalLights';

const { wholeM, lampM } = STREET_RULES.signals.drawn;
const heads = [0, wholeM - 1, wholeM + 1, lampM - 1, lampM + 1].map((x) => ({ x, z: 0 }));

describe('which traffic lights are drawn', () => {
  test('near the camera whole, further off only the lamp, past that nothing', () => {
    expect(pickLights(heads, { x: 0, z: 0 })).toEqual({ whole: [0, 1], lampOnly: [2, 3] });
  });

  test('without a camera, as in the editor, all of them whole', () => {
    expect(pickLights(heads)).toEqual({ whole: [0, 1, 2, 3, 4], lampOnly: [] });
  });
});
