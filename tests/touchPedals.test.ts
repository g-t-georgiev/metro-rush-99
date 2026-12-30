import { describe, expect, test } from 'bun:test';
import { DEFAULT_KEY_BINDINGS, GameInputController, TouchInputAdapter } from '../src/engine/input';
import { GAS_STORAGE_KEY, GasPreference } from '../src/game/services/GasPreference';
import { hudLayout } from '../src/ui/hud/hudLayout';

const { gas, nitro } = hudLayout({ width: 844, height: 390, touch: true, safe: { top: 0, right: 0, bottom: 0, left: 0 } }).buttons!;
const middle = (r: typeof gas) => [r.x + r.w / 2, r.y + r.h / 2] as const;

function touch(mode: 'hand' | 'auto' = 'hand') {
  // As the game does: what a step reads comes from the controller.
  const controller = new GameInputController();
  const { touch: adapter } = controller;
  adapter.setGas(mode);
  adapter.pedals.place(mode === 'auto' ? gas : nitro);
  const drive = () => {
    controller.beginStep();
    const { throttle, brake, nitro: boost, steer } = controller.getDriveInputs();
    return { throttle, brake, boost, steer };
  };
  return { controller, adapter, pedals: adapter.pedals, drive };
}
const still = { throttle: 0, brake: 0, boost: false, steer: 0 };

describe('gas and N2O under one thumb', () => {
  test('N2O alone gives full gas too', () => {
    const { pedals, drive } = touch();
    expect(drive()).toEqual(still);
    pedals.down(1, ...middle(nitro));
    expect(drive()).toEqual({ ...still, throttle: 1, boost: true });
    pedals.up(1);
    expect(drive()).toEqual(still);
  });

  test('a thumb slides from the gas onto N2O and back, and the gas never lets go', () => {
    const { pedals, drive } = touch();
    const [[gx, gy], [nx, ny]] = [middle(gas), middle(nitro)];
    pedals.down(1, gx, gy);
    const boosts: boolean[] = [];
    for (let i = 0; i <= 40; i++) {
      const t = i <= 20 ? i / 20 : (40 - i) / 20;
      pedals.move(1, gx + (nx - gx) * t, gy + (ny - gy) * t);
      const { throttle, boost } = drive();
      expect(throttle).toBe(1);
      boosts.push(boost === true);
    }
    expect([boosts[0], boosts[20], boosts[40]]).toEqual([false, true, false]);
    // On once and off once, with no flicker on the way.
    expect(boosts.filter((b, i) => i > 0 && b !== boosts[i - 1]!)).toHaveLength(2);
    // Off both, but still down: the gas stays.
    pedals.move(1, 300, 100);
    expect(drive()).toEqual({ ...still, throttle: 1 });
    pedals.up(1);
    expect(drive()).toEqual(still);
  });

  test('two thumbs: each counts until it is lifted', () => {
    const { adapter, pedals, drive } = touch();
    pedals.down(1, ...middle(gas));
    pedals.down(2, ...middle(nitro));
    adapter.setActionState('steerLeft', 1);
    expect(drive()).toEqual({ throttle: 1, brake: 0, boost: true, steer: 1 });
    pedals.up(1);
    expect(drive()).toEqual({ throttle: 1, brake: 0, boost: true, steer: 1 });
    pedals.up(2);
    expect(drive()).toEqual({ ...still, steer: 1 });
  });

  test('a pointer the system takes away, or the menu, lets go for good', () => {
    const { controller, pedals, drive } = touch();
    pedals.down(1, ...middle(nitro));
    pedals.up(1);
    // The browser says it twice (cancelled, then capture lost), and moves may still come.
    pedals.up(1);
    pedals.move(1, ...middle(nitro));
    expect(drive()).toEqual(still);

    pedals.down(2, ...middle(gas));
    controller.setSuspended(true);
    controller.setSuspended(false);
    pedals.move(2, ...middle(nitro));
    expect(drive()).toEqual(still);
  });

  test('the brake ends N2O and its gas, but not a gas held by hand', () => {
    const { adapter, pedals, drive } = touch();
    pedals.down(1, ...middle(nitro));
    adapter.setActionState('brake', 1);
    expect(drive()).toEqual({ ...still, brake: 1 });
    pedals.move(1, ...middle(gas));
    expect(drive()).toEqual({ ...still, throttle: 1, brake: 1 });
  });
});

describe('automatic gas', () => {
  test('waits for the first touch, then holds until the brake, which still reverses', () => {
    const { adapter, pedals, drive } = touch('auto');
    for (let i = 0; i < 5; i++) expect(drive()).toEqual(still);
    adapter.setActionState('steerRight', 1);
    expect(drive().throttle).toBe(1);
    adapter.setActionState('steerRight', 0);
    expect(drive()).toEqual({ ...still, throttle: 1 });
    // Only the brake reaches the car, so it goes backward from a stop as ever.
    adapter.setActionState('brake', 1);
    expect(drive()).toEqual({ ...still, brake: 1 });
    adapter.setActionState('brake', 0);
    expect(drive()).toEqual({ ...still, throttle: 1 });
    // The big button in the place of the gas.
    pedals.down(1, ...middle(gas));
    expect(drive()).toEqual({ ...still, throttle: 1, boost: true });
  });

  test('does not drive off by itself after the menu or at the start of an event', () => {
    const { controller, adapter, drive } = touch('auto');
    adapter.setActionState('steerLeft', 1);
    adapter.setActionState('steerLeft', 0);
    expect(drive().throttle).toBe(1);
    controller.setSuspended(true);
    expect(drive()).toEqual(still);
    controller.setSuspended(false);
    expect(drive()).toEqual(still);

    adapter.setActionState('steerLeft', 1);
    adapter.setActionState('steerLeft', 0);
    adapter.restGas();
    expect(drive()).toEqual(still);
    // The horn is no wish to drive.
    adapter.triggerPress('horn');
    expect(drive()).toEqual(still);
  });

  test('other devices are not touched by it, and by hand is the default', () => {
    const adapter = new TouchInputAdapter();
    const buffer = { analog: { throttle: 0.4, brake: 0, nitro: 0 }, pressed: new Set() } as unknown as Parameters<TouchInputAdapter['poll']>[0];
    adapter.setActionState('steerLeft', 1);
    adapter.poll(buffer, DEFAULT_KEY_BINDINGS);
    expect(buffer.analog.throttle).toBe(0.4);

    const kept = new Map<string, string>();
    const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const preference = new GasPreference(store as ConstructorParameters<typeof GasPreference>[0]);
    expect(preference.load()).toBe('hand');
    preference.save('auto');
    expect([preference.load(), kept.get(GAS_STORAGE_KEY)]).toEqual(['auto', 'auto']);
    kept.set(GAS_STORAGE_KEY, 'nonsense');
    expect(preference.load()).toBe('hand');
  });
});
