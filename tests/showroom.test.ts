import { expect, test } from 'bun:test';
import { buildTurntableRing } from '../src/game/showroomRenderer';

test('the turntable ring is a band: it leaves the floor inside it open and faces up', () => {
  const { positions: p, indices } = buildTurntableRing(3.62, 3.74, [0, 1, 1]);
  expect(indices.length).toBeGreaterThan(0);
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => ({ x: p[indices[t + k] * 3], z: p[indices[t + k] * 3 + 2] }));
    // The middle of every triangle lies in the band, so none reaches across the floor.
    const r = Math.hypot((a.x + b.x + c.x) / 3, (a.z + b.z + c.z) / 3);
    expect(r).toBeGreaterThan(3.55);
    // Counter-clockwise from above: back faces are culled.
    expect((b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z)).toBeGreaterThan(0);
  }
});
