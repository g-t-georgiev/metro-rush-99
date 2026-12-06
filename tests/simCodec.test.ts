import { describe, expect, test } from 'bun:test';
import {
  decodeSimCar,
  encodeSimCar,
  SIM_HISTORY,
  SIM_ROW_LENGTH,
  SimCarDTO,
  SimStateDecoder,
  SimStateEncoder,
} from '@metro/shared';

function car(peerId: string, x: number, moving = true): SimCarDTO {
  return {
    peerId,
    ack: 120,
    at: 2.016667,
    tp: 3,
    kmh: moving ? 87 : 0,
    drift: false,
    s: {
      position: [x, 0.62314, -44.02],
      rotation: [0, -0.0866336, 0, 0.9962402],
      velocity: moving ? [-12.3456, 0, 20.001] : [0, 0, 0],
      angularVelocity: [0, moving ? 0.4 : 0, 0],
      steer: 0.21,
      suspension: [0.2023, 0.2023, 0.2023, 0.2023],
      health: 87.5,
      disabledTimer: 0,
      deformLevels: [0.1, 0, 0, 0],
      transmissionMode: 'auto',
      manualGear: 1,
      reverseArmed: true,
      stoppedSec: 0,
      sinkTimer: 0,
      sinkAt: [0, 0, 0],
    },
  };
}

describe('sim:state encoding', () => {
  test('a car round-trips through a row within its precision', () => {
    const c = car('a', 71.69412376);
    const row = encodeSimCar(c);
    expect(row).toHaveLength(SIM_ROW_LENGTH);
    expect(row.every(Number.isInteger)).toBe(true);
    const back = decodeSimCar('a', row);
    expect(back.s.position[0]).toBeCloseTo(71.694, 3);
    expect(back.s.rotation[1]).toBeCloseTo(-0.0866, 4);
    expect(back.s.transmissionMode).toBe('auto');
    expect(back.s.reverseArmed).toBe(true);
    expect(back).toMatchObject({ ack: 120, tp: 3, kmh: 87, drift: false });
    expect(back.at).toBeCloseTo(2.017, 3);
  });

  test('after an acknowledgement only changes are sent, and they decode to the same cars', () => {
    const enc = new SimStateEncoder();
    const dec = new SimStateDecoder();
    const first = enc.encode([car('a', 10), car('parked', 5, false)], 1);
    expect(first.base).toBe(-1);
    dec.decode(first);
    enc.ack(dec.latest);
    const second = enc.encode([car('a', 10.5), car('parked', 5, false)], 1.05);
    expect(second.base).toBe(first.id);
    const parked = second.cars.find((c) => c.p === 'parked')!;
    expect(parked.d).toEqual([]);
    expect(second.cars.find((c) => c.p === 'a')!.d).toHaveLength(2);
    const cars = dec.decode(second)!;
    expect(cars.find((c) => c.peerId === 'a')!.s.position[0]).toBe(10.5);
    expect(cars.find((c) => c.peerId === 'parked')!.s.position[0]).toBe(5);
    // Smaller than full rows by far.
    expect(JSON.stringify(second).length).toBeLessThan(JSON.stringify(first).length / 3);
  });

  test('the vehicle id goes with full rows and changes, and stays known between them', () => {
    const enc = new SimStateEncoder();
    const dec = new SimStateDecoder();
    const withCar = (x: number, vehicleId: string) => ({ ...car('a', x), vehicleId });
    const first = enc.encode([withCar(1, 'rumbler_68')], 0);
    expect(first.cars[0].v).toBe('rumbler_68');
    expect(dec.decode(first)![0].vehicleId).toBe('rumbler_68');
    enc.ack(dec.latest);
    const same = enc.encode([withCar(2, 'rumbler_68')], 0.05);
    expect(same.cars[0].v).toBeUndefined();
    expect(dec.decode(same)![0].vehicleId).toBe('rumbler_68');
    enc.ack(dec.latest);
    const swapped = enc.encode([withCar(3, 'metro_bus')], 0.1);
    expect(swapped.cars[0].v).toBe('metro_bus');
    expect(dec.decode(swapped)![0].vehicleId).toBe('metro_bus');
  });

  test('a car that joined since the base comes as a full row', () => {
    const enc = new SimStateEncoder();
    const dec = new SimStateDecoder();
    dec.decode(enc.encode([car('a', 1)], 0));
    enc.ack(dec.latest);
    const s = enc.encode([car('a', 1), car('b', 2)], 0.05);
    expect(s.cars.find((c) => c.p === 'b')!.f).toHaveLength(SIM_ROW_LENGTH);
    expect(dec.decode(s)!.map((c) => c.peerId).sort()).toEqual(['a', 'b']);
  });

  test('a state whose base the client never got is dropped, and an ack too old falls back to full rows', () => {
    const enc = new SimStateEncoder();
    const dec = new SimStateDecoder();
    const lost = enc.encode([car('a', 1)], 0);
    enc.ack(lost.id); // as if acknowledged by a client that then lost its memory
    const s = enc.encode([car('a', 2)], 0.05);
    expect(dec.decode(s)).toBeNull();

    const enc2 = new SimStateEncoder();
    const first = enc2.encode([car('a', 1)], 0);
    enc2.ack(first.id);
    for (let i = 0; i < SIM_HISTORY; i++) enc2.encode([car('a', i)], i);
    expect(enc2.encode([car('a', 99)], 99).base).toBe(-1);
  });

  test('an acknowledgement of a state never sent is ignored', () => {
    const enc = new SimStateEncoder();
    enc.ack(500);
    expect(enc.encode([car('a', 1)], 0).base).toBe(-1);
  });
});
