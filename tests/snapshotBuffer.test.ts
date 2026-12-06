import { describe, expect, test } from 'bun:test';
import { quat, vec3 } from '@metro/sim/engine/math';
import { BASE_INTERP_DELAY_S, MAX_EXTRAPOLATE_S, PlaybackClock, SnapshotBuffer } from '../src/engine/snapshotBuffer';

/** A car driving along +x at 20 m/s, as states at time t. */
function at(t: number) {
  return { t, position: vec3.create(20 * t, 0.6, 0), rotation: quat.identity(), velocity: vec3.create(20, 0, 0) };
}

describe('remote car interpolation', () => {
  test('between two states the car is where it drove, not on a straight line guess', () => {
    const b = new SnapshotBuffer();
    b.push(at(1));
    b.push(at(1.05));
    const p = vec3.create();
    const q = quat.identity();
    b.sample(1.025, p, q);
    expect(p.x).toBeCloseTo(20.5, 6);
  });

  test('Hermite follows a curve from the velocities', () => {
    const b = new SnapshotBuffer();
    // A quarter circle of radius 10 at 10 m/s, sampled at its ends only.
    const T = (Math.PI * 10) / 2 / 10;
    b.push({ t: 0, position: vec3.create(10, 0, 0), rotation: quat.identity(), velocity: vec3.create(0, 0, 10) });
    b.push({ t: T, position: vec3.create(0, 0, 10), rotation: quat.identity(), velocity: vec3.create(-10, 0, 0) });
    const p = vec3.create();
    b.sample(T / 2, p, quat.identity());
    // Halfway round the circle is at radius 10; a straight line would be at 7.07.
    expect(Math.hypot(p.x, p.z)).toBeGreaterThan(9.5);
  });

  test('states arriving out of order are put in order, a duplicate replaces', () => {
    const b = new SnapshotBuffer();
    b.push(at(1.1));
    b.push(at(1));
    b.push(at(1.05));
    b.push(at(1.05));
    expect(b.size).toBe(3);
    const p = vec3.create();
    b.sample(1.075, p, quat.identity());
    expect(p.x).toBeCloseTo(21.5, 6);
  });

  test('past the newest state it carries on a little, then stops', () => {
    const b = new SnapshotBuffer();
    b.push(at(1));
    const p = vec3.create();
    b.sample(1.1, p, quat.identity());
    expect(p.x).toBeCloseTo(22, 6);
    b.sample(5, p, quat.identity());
    expect(p.x).toBeCloseTo(20 + 20 * MAX_EXTRAPOLATE_S, 6);
  });

  test('a teleport between two states is a jump, not a slide across the city', () => {
    const b = new SnapshotBuffer();
    b.push(at(1));
    b.push({ ...at(1.05), position: vec3.create(-300, 0.6, 80) });
    const p = vec3.create();
    b.sample(1.01, p, quat.identity());
    expect(p.x).toBe(20);
    b.sample(1.04, p, quat.identity());
    expect(p.x).toBe(-300);
  });

  test('the clock draws behind the sender by the delay, and waits longer when arrivals jitter', () => {
    const steady = new PlaybackClock();
    for (let i = 0; i < 200; i++) steady.observe(100 + i * 0.05, 5 + i * 0.05 + 0.04);
    expect(steady.delay).toBeCloseTo(BASE_INTERP_DELAY_S, 3);
    // Sender time 100 + 199*0.05 arrived at local 5 + 199*0.05 + 0.04.
    expect(steady.renderTime(5 + 199 * 0.05 + 0.04)).toBeCloseTo(100 + 199 * 0.05 - BASE_INTERP_DELAY_S, 2);

    const shaky = new PlaybackClock();
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 200; i++) shaky.observe(100 + i * 0.05, 5 + i * 0.05 + 0.04 + rnd() * 0.08);
    expect(shaky.delay).toBeGreaterThan(steady.delay + 0.03);
  });

  test('a jump in the sender clock starts the clock over', () => {
    const c = new PlaybackClock();
    c.observe(100, 5);
    c.observe(5000, 5.05);
    expect(c.renderTime(5.05)).toBeCloseTo(5000 - BASE_INTERP_DELAY_S, 6);
  });
});
