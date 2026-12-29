import { describe, expect, test } from 'bun:test';
import { type MissionStep, missionSteps } from '@metro/content';
import { closesStreets, goalOf, limitOf, stepOf } from '@metro/sim/game/mission/blocks';
import { getLevel } from '@metro/sim/game/content/levels';
import { emptyWorldState, type MissionDefinition, MissionManager, missionsFromLevel, type MissionWorldState } from '@metro/sim/game/missions';

const FWD = { x: 0, y: 0, z: -1 };
const FINISH = { x: 0, z: -100, radius: 10, label: 'Finish' };
const mission = (def: Partial<MissionDefinition>): MissionDefinition => ({
  id: 'm',
  title: 'Test',
  subtitle: '',
  kind: 'blitz',
  timeLimitSec: 0,
  spawn: { x: 0, y: 0.6, z: 0, yawRad: 0 },
  checkpoints: [FINISH],
  ...def,
});

/** One step at a place, with something happening in the world. */
function step(m: MissionManager, z: number, dt: number, world: Partial<MissionWorldState> = {}, wrecked = false): void {
  m.step({ x: 0, y: 0, z }, FWD, 0, dt, true, wrecked, { ...emptyWorldState(), ...world });
}
const result = (m: MissionManager) => [m.state, m.getHudState({ x: 0, y: 0, z: 0 }, FWD).failReason];

describe('a mission in the game is made of the same blocks as in its file', () => {
  for (const id of ['midtown', 'chicago']) {
    test(id, () => {
      const level = getLevel(id);
      missionsFromLevel(level).forEach((def, i) => {
        const inFile = missionSteps(level.missions[i]) ?? [null];
        const inGame = (def.stages ?? [def]).map(stepOf);
        // The game has markers by their number where the file has their ids.
        const stops = level.missions[i].checkpoints ?? [];
        const limits = (s: MissionStep) => s.limits.map((l) => (l.type === 'time' && l.bonus ? { ...l, bonus: l.bonus.map((b) => ({ ...b, at: stops.includes(b.at) ? String(stops.indexOf(b.at)) : b.at })) } : l));
        const scene = (s: MissionStep) => (s.scene.pits ? { ...s.scene, pits: s.scene.pits.map((_, n) => n) } : s.scene);
        const shape = (s: (typeof inFile)[number]) => s && { goals: s.goals.map((g) => g.type), limits: limits(s), scene: scene(s), car: s.car };
        expect(inGame.map(shape)).toEqual(inFile.map(shape));
        expect(closesStreets(def)).toBe(def.kind === 'circuit');
      });
    });
  }

  test('free roam has none', () => {
    const cruise = mission({ kind: 'cruise', checkpoints: [] });
    expect(stepOf(cruise)).toBeNull();
    expect(goalOf(cruise, 'gates')).toBeNull();
    expect(limitOf(cruise, 'wreck')).toBeNull();
  });
});

/** A director on the start line of this one event. */
function directing(m: MissionDefinition): MissionManager {
  const director = new MissionManager([m]);
  director.startMissionById(m.id, 0);
  return director;
}

describe('two results in the same step', () => {
  test('over the line and out of time: whichever came first counts', () => {
    const drive = (limit: number) => {
      const m = directing(mission({ timeLimitByTier: { easy: limit, normal: limit, hard: limit }, timeLimitSec: limit }));
      for (let z = 0; z >= -88; z -= 4) step(m, z, 0.1);
      const before = m.elapsed;
      // One long step, into the gate and past the limit.
      step(m, -93, 1);
      return { m, before };
    };
    const { m, before } = drive(1000);
    expect(m.state).toBe('completed');
    const crossed = m.elapsed;
    expect(crossed).toBeGreaterThan(before);
    expect(result(drive(crossed + 0.01).m)).toEqual(['completed', null]);
    expect(result(drive(crossed - 0.01).m)).toEqual(['failed', 'time']);
  });

  test('anything else: failed beats done', () => {
    const delivery = directing(mission({ kind: 'delivery', fragility: 1 }));
    for (let z = 0; z >= -88; z -= 4) step(delivery, z, 0.1);
    step(delivery, -93, 0.1, { damageTaken: 200 });
    expect(result(delivery)).toEqual(['failed', 'cargo']);

    const stunts = directing(mission({ kind: 'stunt', checkpoints: [], targetScore: 100, timeLimitSec: 10, timeLimitByTier: { easy: 1, normal: 1, hard: 1 } }));
    step(stunts, 0, 1, { stuntPoints: 500 });
    expect(result(stunts)).toEqual(['failed', 'time']);
  });

  test('a wreck ends a race on the spot, and never a circuit', () => {
    const blitz = directing(mission({}));
    step(blitz, 0, 0.1);
    step(blitz, -4, 0.1, {}, true);
    expect(result(blitz)).toEqual(['failed', 'wrecked']);
    expect(blitz.elapsed).toBeCloseTo(0.1);
    const circuit = directing(mission({ kind: 'circuit', laps: 2 }));
    step(circuit, 0, 0.1, {}, true);
    expect(circuit.state).toBe('active');
  });
});
