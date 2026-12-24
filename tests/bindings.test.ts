import { describe, expect, test } from 'bun:test';
import { rebindKey, sanitizeBindings, upgradeSavedBindings } from '../src/engine/input/bindings';
import { DEFAULT_KEY_BINDINGS, GameAction, KeyBindingMap } from '@metro/sim/engine/input/types';

/** Every key code with the actions it drives, for spotting duplicates. */
function owners(b: KeyBindingMap): Map<string, GameAction[]> {
  const map = new Map<string, GameAction[]>();
  for (const action of Object.keys(b) as GameAction[]) {
    for (const code of b[action]) map.set(code, [...(map.get(code) ?? []), action]);
  }
  return map;
}
const duplicates = (b: KeyBindingMap) => [...owners(b).values()].filter((a) => a.length > 1);

describe('key rebinding (bug: duplicate bindings)', () => {
  test('taking a key used elsewhere moves it, so it never drives two actions', () => {
    // KeyH toggles headlights by default; bind it to the handbrake.
    const { bindings, takenFrom } = rebindKey(DEFAULT_KEY_BINDINGS, 'handbrake', 'KeyH');
    expect(takenFrom).toBe('toggleHeadlights');
    expect(bindings.handbrake).toEqual(['KeyH', 'Space']);
    expect(duplicates(bindings)).toEqual([]);
  });

  test('an action left with no key gets the one that was displaced (a swap)', () => {
    // Throttle is W / ArrowUp; binding KeyH pushes ArrowUp out, and headlights take it.
    const { bindings } = rebindKey(DEFAULT_KEY_BINDINGS, 'throttle', 'KeyH');
    expect(bindings.throttle).toEqual(['KeyH', 'KeyW']);
    expect(bindings.toggleHeadlights).toEqual(['ArrowUp']);
    expect(duplicates(bindings)).toEqual([]);
  });

  test('rebinding an action to its own key just makes it primary', () => {
    const { bindings, takenFrom } = rebindKey(DEFAULT_KEY_BINDINGS, 'throttle', 'ArrowUp');
    expect(takenFrom).toBeNull();
    expect(bindings.throttle).toEqual(['ArrowUp', 'KeyW']);
  });

  test('the input map is not mutated', () => {
    const before = JSON.stringify(DEFAULT_KEY_BINDINGS);
    rebindKey(DEFAULT_KEY_BINDINGS, 'handbrake', 'KeyH');
    expect(JSON.stringify(DEFAULT_KEY_BINDINGS)).toBe(before);
  });
});

describe('loading saved bindings', () => {
  test('a save with a key under two actions keeps it only on the first', () => {
    const saved = { ...DEFAULT_KEY_BINDINGS, handbrake: ['KeyH', 'Space'] };
    const b = sanitizeBindings(saved);
    expect(duplicates(b)).toEqual([]);
    expect(b.handbrake).toEqual(['KeyH', 'Space']);
    expect(b.toggleHeadlights).toEqual([]);
  });

  test('junk, unknown actions and repeats are ignored; missing actions get defaults', () => {
    const b = sanitizeBindings({ throttle: ['KeyI', 'KeyI', 'KeyO', 'KeyP'], brake: 7, flyUp: ['KeyX'] });
    expect(b.throttle).toEqual(['KeyI', 'KeyO']);
    expect(b.brake).toEqual(DEFAULT_KEY_BINDINGS.brake);
    expect('flyUp' in b).toBe(false);
    expect(sanitizeBindings(null)).toEqual(DEFAULT_KEY_BINDINGS);
  });

  test('bindings from before M was the map get the new keys, unless the player chose their own', () => {
    const old = { ...DEFAULT_KEY_BINDINGS, nextMission: ['KeyM'], openWorldMap: ['KeyY'], horn: ['KeyI'] };
    const b = sanitizeBindings(upgradeSavedBindings(old));
    expect([b.openWorldMap, b.nextMission, b.horn]).toEqual([['KeyM', 'KeyY'], ['KeyJ'], ['KeyI']]);
    const own = { ...old, nextMission: ['KeyP'], openWorldMap: ['KeyO'] };
    expect(upgradeSavedBindings(own)).toEqual(own);
    const usesJ = sanitizeBindings(upgradeSavedBindings({ ...old, horn: ['KeyJ'] }));
    expect([usesJ.horn, usesJ.nextMission]).toEqual([['KeyJ'], []]);
    expect(duplicates(DEFAULT_KEY_BINDINGS)).toEqual([]);
  });
});
