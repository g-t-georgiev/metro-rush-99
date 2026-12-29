import { describe, expect, test } from 'bun:test';
import { isRaceMission } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, RivalBrainComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { RACE_CHOICES } from '@metro/sim/game/content/raceChoices';
import { closesStreets, noTraffic, stepOf } from '@metro/sim/game/mission/blocks';
import type { BestRuns, TimedRun } from '@metro/sim/game/mission/gateRun';
import { runKey } from '@metro/sim/game/mission/stages';
import { emptyWorldState, type MissionDefinition, MissionManager, missionsFromLevel } from '@metro/sim/game/missions';
import { practiceFor, raceAfter, withSetup } from '@metro/sim/game/raceSetup';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
const PRACTICE = practiceFor(null);
const FORWARD = { x: 0, y: 0, z: -1 };
const RACES = ['midtown', 'chicago'].flatMap((id) => missionsFromLevel(getLevel(id)).filter((m) => isRaceMission(m) && !m.stage).map((mission) => ({ id, mission })));

/** Two laps of a square, 60 m a side, against a clock no one could beat. */
const SQUARE: MissionDefinition = {
  id: 'square',
  title: 'Square',
  subtitle: '',
  kind: 'checkpoint',
  timeLimitSec: 1,
  bonusSec: [5, 0, 0, 0],
  laps: 2,
  hasRivals: true,
  spawn: { x: 0, y: 0.8, z: 0, yawRad: 0 },
  checkpoints: [
    { x: 0, z: -60, radius: 8, label: 'One' },
    { x: 60, z: -60, radius: 8, label: 'Two' },
    { x: 60, z: 0, radius: 8, label: 'Three' },
    { x: 0, z: 0, radius: 8, label: 'Finish' },
  ],
};

/** Drives the square at this speed, wrecked all the way if asked. */
function drive(m: MissionManager, speedMs: number, wrecked = false): void {
  const { checkpoints, laps = 1 } = m.getCurrentMission();
  const at = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < checkpoints.length * laps; i++) {
    const to = checkpoints[i % checkpoints.length];
    for (let left = Math.hypot(to.x - at.x, to.z - at.z); left > 0; left -= speedMs * DT) {
      const k = Math.min(1, (speedMs * DT) / left);
      at.x += (to.x - at.x) * k;
      at.z += (to.z - at.z) * k;
      m.step(at, FORWARD, 0, DT, true, wrecked, emptyWorldState());
    }
  }
  // Clear of the finish.
  for (let i = 0; i < 60; i++) m.step({ ...at, x: at.x - i * 0.4 }, FORWARD, 0, DT, true, wrecked, emptyWorldState());
}

describe('the rules of practice', () => {
  test('every race of both cities keeps its course, and loses its rivals and all that could end it', () => {
    expect(new Set(RACES.map((r) => r.mission.kind))).toEqual(new Set(['blitz', 'checkpoint', 'circuit']));
    for (const { mission } of RACES) {
      const p = withSetup(mission, PRACTICE);
      const [was, now] = [stepOf(mission)!, stepOf(p)!];
      expect(now.goals).toEqual(was.goals);
      expect(now.limits).toEqual([]);
      expect(now.scene).toMatchObject({ rivals: false, police: 'off' });
      expect(closesStreets(p)).toBe(closesStreets(mission));
      expect(noTraffic(p)).toBe(noTraffic(mission));
      expect(p).toMatchObject({ hasRivals: false, timeLimitSec: 0 });
      expect([p.timeLimitByTier, p.bonusSec, p.smallGoals]).toEqual([undefined, undefined, undefined]);
      for (const key of ['checkpoints', 'slalom', 'pits', 'carClass', 'laps', 'spawn', 'anyOrder'] as const) expect(p[key]).toEqual(mission[key]);
    }
  });

  test('who else is in the streets is a matter of the race choices', () => {
    const { practice } = RACE_CHOICES;
    const usual = { ...practice };
    const { mission } = RACES.find((r) => r.mission.id === 'checkpoint-midtown-loop')!;
    try {
      Object.assign(practice, { traffic: false, police: true });
      const p = withSetup(mission, PRACTICE);
      expect(noTraffic(p)).toBe(true);
      expect(stepOf(p)!.scene.police).toBe(stepOf(mission)!.scene.police);
      expect(stepOf(p)!.limits).toEqual([]);
    } finally {
      Object.assign(practice, usual);
    }
  });

  test('laps and weather go with it, opponents wait for the race after it', () => {
    const setup = { laps: 5, opponents: 2, weather: 'rain' as const };
    const p = withSetup(RACES.find((r) => r.mission.kind === 'circuit')!.mission, practiceFor(setup));
    expect(p.laps).toBe(5);
    expect(raceAfter(p.setup!)).toEqual(setup);
    expect(raceAfter(PRACTICE)).toBeNull();
    expect(runKey(p)).toBe(`${p.id}~laps5-rain-practice`);
    expect(runKey(withSetup(p, practiceFor({ laps: 5, weather: 'rain' })))).toBe(runKey(p));
  });

  test('neither the clock nor a wreck ends it, where either ends the race', () => {
    const m = new MissionManager([SQUARE]);
    m.startMissionById('square', 0);
    drive(m, 20);
    expect(m.getHudState({ x: 0, y: 0, z: 0 }, FORWARD).failReason).toBe('time');
    m.startMissionById('square', 0);
    drive(m, 20, true);
    expect(m.getHudState({ x: 0, y: 0, z: 0 }, FORWARD).failReason).toBe('wrecked');
    m.startMissionById('square', 0, PRACTICE);
    drive(m, 20, true);
    expect(m.state).toBe('completed');
  });

  test('at the end every lap is timed against the best practice, which is kept apart from the race', () => {
    const kept: TimedRun[] = [];
    const store: BestRuns = { recall: () => null, keep: (run) => void kept.push(run) };
    const m = new MissionManager([SQUARE]);
    m.saveBestRuns(store);
    const hud = () => m.getHudState({ x: 0, y: 0, z: 0 }, FORWARD);
    m.startMissionById('square', 0, PRACTICE);
    expect(hud()).toMatchObject({ totalRacers: 1, timeRemainingSec: 0, targetBonusSec: 0, allSplits: [], smallGoals: [] });
    drive(m, 20);
    expect(hud().allSplits.map((s) => [s.label, s.deltaSec])).toEqual([['Lap 1', null], ['Lap 2', null]]);
    m.retry(0);
    expect(m.getCurrentMission().setup).toEqual(PRACTICE);
    expect(hud().allSplits).toEqual([]);
    drive(m, 30);
    const { allSplits, elapsedSec } = hud();
    expect(allSplits).toHaveLength(2);
    for (const { deltaSec } of allSplits) expect(deltaSec).toBeLessThan(0);
    expect(allSplits[1].timeSec).toBeCloseTo(elapsedSec, 6);
    expect(kept.map((r) => r.id)).toEqual(['square~practice', 'square~practice']);
  });

  test('without laps every checkpoint is listed', () => {
    const m = new MissionManager([{ ...SQUARE, laps: undefined }]);
    m.startMissionById('square', 0, PRACTICE);
    drive(m, 20);
    expect(m.getHudState({ x: 0, y: 0, z: 0 }, FORWARD).allSplits.map((s) => s.label)).toEqual(['One', 'Two', 'Three', 'Finish']);
  });
});

test('a wrecked car is repaired and drives on, in a race that a wreck would end', () => {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
  const wreck = (practice: boolean) => {
    sim.startMission('blitz-harbor-dash', practice ? PRACTICE : undefined);
    for (let i = 0; i < 60; i++) sim.step(DT);
    sim.vehicle.applyDamageImpulse(200, 0, -1);
    expect(sim.vehicle.health).toBe(0);
    for (let i = 0; i < 6 / DT; i++) sim.step(DT);
    return sim.missions.state;
  };
  expect(wreck(false)).toBe('failed');
  expect(wreck(true)).toBe('active');
  expect(sim.vehicle.health).toBeGreaterThan(0);
  expect(sim.vehicle.disabledTimer).toBe(0);
}, 30_000);

test('on the road: no rivals, traffic as usual, no police after a speeder, no street racer asking, and rivals again in the race', () => {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  const active = (brain: typeof RivalBrainComponent | typeof TrafficBrainComponent) =>
    sim.ecs.query(brain as typeof RivalBrainComponent, KinematicBodyComponent).filter((id) => sim.ecs.requireComponent(id, ActiveComponent).active).length;
  sim.startMission('checkpoint-midtown-loop', PRACTICE);
  let [traffic, chased, offers] = [0, 0, 0];
  for (let i = 0; i < 20 / DT; i++) {
    sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
    sim.step(DT);
    expect(active(RivalBrainComponent)).toBe(0);
    traffic = Math.max(traffic, active(TrafficBrainComponent));
    if (sim.police.anyChasing) chased++;
    if (sim.roamers.getChallengeCandidate(sim.ecs)) offers++;
  }
  expect(sim.missions.state).toBe('active');
  expect(traffic).toBeGreaterThan(5);
  expect([chased, offers]).toEqual([0, 0]);
  sim.startMission('checkpoint-midtown-loop');
  for (let i = 0; i < 5; i++) sim.step(DT);
  expect(active(RivalBrainComponent)).toBe(3);
}, 30_000);
