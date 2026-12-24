import { describe, expect, test } from 'bun:test';
import type { RaceStateDTO } from '@metro/shared';
import { raceCourse } from '@metro/sim/game/raceGates';
import { onlineRacers, type Racer, RaceStandings } from '../src/game/raceStandings';

const racer = (id: string, distanceM: number, over: Partial<Racer> = {}): Racer => ({ id, name: id.toUpperCase(), me: id === 'me', distanceM, finishSec: null, ...over });
const short = (rows: ReturnType<RaceStandings['update']>) => rows?.map((r) => `${r.place} ${r.id} ${r.gap}`.trim());

describe('race standings', () => {
  test('gaps are the seconds since the car in front was where the one behind is', () => {
    const s = new RaceStandings();
    let rows: ReturnType<RaceStandings['update']> = null;
    // 40, 30 and 20 m/s from one line, for 20 s.
    for (let t = 0; t <= 20; t += 0.05) rows = s.update('r', t, [racer('me', 30 * t), racer('fast', 40 * t), racer('slow', 20 * t)]);
    // At 600 m the fast one was there after 15 s; the slow one is at 400 m, where the player was after 13.3 s.
    expect(rows!.map((r) => r.id)).toEqual(['fast', 'me', 'slow']);
    expect(Number(rows![0].gap)).toBeCloseTo(-5, 0);
    expect(Number(rows![2].gap)).toBeCloseTo(6.67, 0);
    expect(rows![1].gap).toBe('');
  });

  test('a gap holds still while everyone brakes for the same corner', () => {
    const s = new RaceStandings();
    // Both do 40 m/s up to 400 m, then 10 m/s; one started 2 s later.
    const at = (t: number) => (t <= 0 ? 0 : t <= 10 ? 40 * t : 400 + 10 * (t - 10));
    const seen = new Set<string>();
    for (let t = 0; t <= 20; t += 0.05) {
      const rows = s.update('r', t, [racer('me', at(t - 2)), racer('a', at(t))]);
      if (t > 4) seen.add(rows![0].gap);
    }
    expect([...seen]).toEqual(['-2.0']);
  });

  test('on the grid there is nothing to say yet, and the list stays put between refreshes', () => {
    const s = new RaceStandings();
    const first = s.update('r', 0, [racer('me', -13), racer('a', 0)]);
    expect(short(first)).toEqual(['1 a', '2 me']);
    expect(s.update('r', 0.1, [racer('me', 5), racer('a', 0)])).toBe(first);
    expect(short(s.update('r', 0.3, [racer('me', 5), racer('a', 0)]))![0]).toBe('1 me');
  });

  test('finished cars stand by their times, and one that is out comes last', () => {
    const s = new RaceStandings();
    const rows = s.update('r', 90, [racer('out', 900, { out: true }), racer('me', 1000, { finishSec: 82.5 }), racer('b', 1000, { finishSec: 80 }), racer('c', 700)]);
    expect(rows!.map((r) => r.id)).toEqual(['b', 'me', 'c', 'out']);
    expect([rows![0].gap, rows![3].gap]).toEqual(['-2.5', 'Out']);
  });

  test('rewinding forgets what has not happened yet; another race or an empty road starts afresh', () => {
    const s = new RaceStandings();
    for (let t = 0; t <= 10; t += 0.05) s.update('r', t, [racer('me', 30 * t), racer('a', 40 * t)]);
    // Back to 5 s, then the other car crawls: it was where the player is now 1 s ago, not the 2 s of before.
    for (let t = 5; t <= 8; t += 0.05) s.update('r', t, [racer('me', 30 * t), racer('a', 200 + 20 * (t - 5))]);
    expect(Number(s.current![0].gap)).toBeCloseTo(-1, 0);
    expect(s.update('r', 8, [racer('me', 1)])).toBeNull();
    expect(short(s.update('other', 0, [racer('me', 0), racer('a', 3)]))).toEqual(['1 a', '2 me']);
  });

  test('online: the grid in the server\'s order, without those only watching', () => {
    const course = raceCourse({ kind: 'checkpoint', spawn: { x: 0, y: 0, z: 0, yawRad: 0 }, checkpoints: [{ x: 0, z: -100 }, { x: 0, z: -300 }] } as never);
    const r = (peerId: string, slot: number, checkpointIndex = 0) => ({ peerId, name: `N-${peerId}`, slot, lap: 1, checkpointIndex, finishMs: null, dnf: false });
    const race = { phase: 'racing', mode: 'race', racers: [r('b', 1, 1), r('me', 0), r('watching', -1)] } as unknown as RaceStateDTO;
    const cars = onlineRacers(race, 'me', course, { x: 0, z: -60 }, [{ peerId: 'b', x: 0, z: -150 }]);
    expect(cars.map((c) => [c.id, c.me, Math.round(c.distanceM)])).toEqual([['b', false, 150], ['me', true, 60]]);
    // No state from the other car yet: it counts from its last checkpoint.
    expect(Math.round(onlineRacers(race, 'me', course, { x: 0, z: -60 }, [])[0].distanceM)).toBe(100);
    expect(onlineRacers({ ...race, mode: 'pursuit' }, 'me', course, { x: 0, z: 0 }, [])).toEqual([]);
    expect(onlineRacers({ ...race, phase: 'lobby' }, 'me', course, { x: 0, z: 0 }, [])).toEqual([]);
    expect(onlineRacers(race, 'watching', course, { x: 0, z: 0 }, [])).toEqual([]);
  });
});
