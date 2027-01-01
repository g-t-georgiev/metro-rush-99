import { describe, expect, test } from 'bun:test';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { HierarchicalSectorGrid, StreamingPace, WorldStreamingStateMachine } from '@metro/sim/game/worldStreaming';
import { FloatUniform, IntUniform, Vec4Uniform } from '../src/engine/uniformValues';
import { DRAW_DISTANCE } from '../src/game/content/drawDistance';

const { planEveryFrames, planEveryM } = DRAW_DISTANCE;

describe('which blocks to load', () => {
  test('is worked out at once at the start and after a jump, else every few pictures', () => {
    const pace = new StreamingPace(10, 12);
    expect(pace.due(0, 0)).toBe(1);
    // Standing: every tenth picture, and none is lost count of.
    const asked = Array.from({ length: 30 }, () => pace.due(0, 0));
    expect(asked.filter((n) => n > 0)).toEqual([10, 10, 10]);
    // A rewind, a reset or fast travel moves the car a long way in one picture.
    expect(pace.due(0, 0)).toBe(0);
    expect(pace.due(300, -40)).toBe(2);
  });

  for (const fps of [11, 60]) {
    test(`asks for each block at most ${planEveryM} m and one picture later than it could, at top speed and ${fps} pictures a second`, () => {
      const bake = bakeLevel(getLevel('chicago'), GAME_CONTENT);
      const grid = HierarchicalSectorGrid.fromBake(bake);
      const speed = 95;
      const plans = new WorldStreamingStateMachine(grid);
      const pace = new StreamingPace(planEveryFrames, planEveryM);
      const { collisionLoadM, fineLoadM, hlodLoadM } = plans.radii;
      let begun = false;
      let asked = 0;
      for (let x = -bake.halfExtent; x < bake.halfExtent; x += speed / fps) {
        const frames = pace.due(x, 40);
        if (!frames) continue;
        const { requestedReads } = plans.evaluate({ x, y: 0.5, z: 40 }, { x: speed, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, bake.roadGraph, frames);
        // The first time all that is round the car is asked for, however near.
        if (begun) {
          for (const key of requestedReads) {
            const { distanceM, tier, priority } = plans.entries.get(key)!;
            const loadM = tier !== 'fine' ? hlodLoadM : priority === 'collision_road' ? collisionLoadM : fineLoadM;
            expect(distanceM).toBeGreaterThan(loadM - planEveryM - speed / fps);
            asked++;
          }
        }
        begun = true;
      }
      expect(asked).toBeGreaterThan(50);
    });
  }
});

describe('uniforms that remember what they hold', () => {
  const sent: unknown[][] = [];
  const note = (name: string) => (_at: unknown, ...v: unknown[]) => void sent.push([name, ...v]);
  const gl = { uniform1f: note('1f'), uniform1i: note('1i'), uniform4f: note('4f') } as unknown as WebGL2RenderingContext;

  test('send the first value and every change, and nothing twice', () => {
    sent.length = 0;
    const f = new FloatUniform(gl, null);
    for (const v of [0, 0, 0.5, 0.5, 0]) f.set(v);
    const i = new IntUniform(gl, null);
    for (const v of [0, 0, 2]) i.set(v);
    expect(sent).toEqual([['1f', 0], ['1f', 0.5], ['1f', 0], ['1i', 0], ['1i', 2]]);
  });

  test('notice a change in a list that is changed in place', () => {
    sent.length = 0;
    const u = new Vec4Uniform(gl, null);
    const tint = new Float32Array([1, 1, 1, 1]);
    u.set(tint);
    u.set(tint);
    tint[3] = 0.5;
    u.set(tint);
    expect(sent).toEqual([['4f', 1, 1, 1, 1], ['4f', 1, 1, 1, 0.5]]);
  });
});
