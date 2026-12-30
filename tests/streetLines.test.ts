import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { RACER_TUNING } from '@metro/sim/game/content/racerTuning';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import type { TrackRibbon } from '@metro/sim/sim/racingLine';
import { RoadCorridor } from '@metro/sim/sim/roadCorridor';
import { Simulation } from '@metro/sim/sim/Simulation';

const looks = spyOn(RoadCorridor.prototype, 'roomAt');
afterEach(() => looks.mockClear());

describe('the racing lines of street racers', () => {
  test('are worked out a few points a step, and every racer near still gets one', () => {
    const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.leaveEvent();
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    // One line of its own per racer (`StreetPilot`).
    const { lines } = (sim.roamers as unknown as { pilot: { lines: Map<number, { ribbon: TrackRibbon }> } }).pilot;
    let most = 0;
    let all = 0;
    for (let i = 0; i < 20 * 60; i++) {
      looks.mockClear();
      sim.step(1 / 60);
      most = Math.max(most, looks.mock.calls.length);
      all += looks.mock.calls.length;
    }
    expect(all).toBeGreaterThan(200);
    expect(most).toBeLessThanOrEqual(RACER_TUNING.line.pointsPerStep);
    expect(lines.size).toBeGreaterThanOrEqual(4);
    for (const { ribbon } of lines.values()) expect(ribbon.samples.length).toBeGreaterThanOrEqual(4);
  }, 20_000);
});
