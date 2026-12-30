import { describe, expect, test } from 'bun:test';
import type { RadioKind } from '@metro/content';
import type { RadioUnit } from '@metro/sim/ecs/events';
import { placeNamed } from '../src/game/policeRadio';
import { drawRadioMark, radioMarkStrength } from '../src/ui/minimap/radioMark';

/** The lines a mark is drawn with, each from one point to the next. */
function linesOf(block: boolean): number[][] {
  const lines: number[][] = [];
  let at: number[] = [];
  const none = () => {};
  drawRadioMark({ save: none, restore: none, beginPath: none, stroke: none, moveTo: (x, y) => (at = [x, y]), lineTo: (x, y) => { lines.push([...at, x, y]); at = [x, y]; }, strokeStyle: '', lineWidth: 1, lineJoin: 'round', globalAlpha: 1 }, 0, 0, 10, block, 1);
  return lines;
}

describe('the mark where the police radio said something is', () => {
  test('is there for what a line places on the map, and for nothing else', () => {
    const unit: RadioUnit = { no: 1, special: '', x: 7, y: 0, z: 8, vx: 0, vz: 0 };
    const at = (kind: RadioKind, part: 'call' | 'answer' = 'call') => placeNamed({ kind, part, unit, place: { x: 3, y: 0, z: 4 } });
    for (const kind of ['block', 'block-known', 'tip', 'air-lost'] as const) expect(at(kind)).toEqual({ x: 3, z: 4 });
    // Of a car that is sent, where it comes from.
    for (const kind of ['sent', 'special'] as const) expect(at(kind)).toEqual({ x: 7, z: 8 });
    for (const kind of ['seen', 'lost', 'air', 'air-home'] as const) expect(at(kind)).toBeNull();
    expect(at('block', 'answer')).toBeNull();
  });

  test('stays, fades and is gone', () => {
    const s = [0, 3000, 6000, 7000, 9000].map((ms) => radioMarkStrength(1000, 1000 + ms, 7));
    expect(s.slice(0, 2)).toEqual([1, 1]);
    expect(s[2]).toBeGreaterThan(0);
    expect(s[2]).toBeLessThan(1);
    expect(s.slice(3)).toEqual([0, 0]);
  });

  test('is four corners with a free middle, and a roadblock is told by its bar, not by color alone', () => {
    const [unit, block] = [linesOf(false), linesOf(true)];
    expect(unit).toHaveLength(8);
    for (const [ax, ay, bx, by] of unit) expect(Math.max(Math.abs(ax + bx), Math.abs(ay + by)) / 2).toBeGreaterThan(9);
    expect(block).toHaveLength(9);
    expect(block[8][1]).toBe(0);
  });
});
