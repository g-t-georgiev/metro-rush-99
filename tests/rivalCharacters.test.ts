import { describe, expect, test } from 'bun:test';
import { DIFFICULTY_TIERS } from '@metro/content';
import { KinematicBodyComponent, RivalBrainComponent, RoamerBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { difficultyLevel } from '@metro/sim/game/content/difficulty';
import { getLevel } from '@metro/sim/game/content/levels';
import { paceAt, RACER_CHARACTERS, racePaceOf, racerCharacter } from '@metro/sim/game/content/racerCharacters';
import { courseLength } from '@metro/sim/game/raceGates';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;

function race(levelId: string, missionId: string) {
  const sim = new Simulation({ level: getLevel(levelId), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.startMission(missionId);
  sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
  for (let i = 0; i < 30; i++) sim.step(DT);
  sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
  const rivals = sim.ecs
    .query(RivalBrainComponent, KinematicBodyComponent)
    .map((id) => ({ brain: sim.ecs.requireComponent(id, RivalBrainComponent), body: sim.ecs.requireComponent(id, KinematicBodyComponent).body }))
    .filter((r) => r.brain.carClass === null);
  return { sim, rivals };
}

describe('racing characters', () => {
  test('are balanced: together no better or worse than the difficulty says', () => {
    expect(RACER_CHARACTERS.length).toBeGreaterThanOrEqual(4);
    for (const key of ['topSpeed', 'cornering', 'braking', 'startPace', 'endPace'] as const) {
      const mean = RACER_CHARACTERS.reduce((sum, c) => sum + c.race[key], 0) / RACER_CHARACTERS.length;
      expect(Math.abs(mean - 1)).toBeLessThan(0.015);
    }
  });

  test('change what the difficulty gives and leave the rest, on every level of it', () => {
    for (const tier of DIFFICULTY_TIERS) {
      const pace = difficultyLevel(tier).rivals;
      const sprinter = racerCharacter('sprinter');
      const own = racePaceOf(sprinter, pace);
      expect(own.topSpeedFactor).toBeCloseTo(pace.topSpeedFactor * sprinter.race.topSpeed, 6);
      expect(own.cornering).toBeLessThan(pace.cornering);
      expect(own.hidden).toEqual(pace.hidden);
      expect(racePaceOf(sprinter, pace)).toBe(own);
    }
  });

  test('one tires, another comes through at the end', () => {
    const [hothead, closer] = [racerCharacter('hothead'), racerCharacter('closer')];
    expect(paceAt(hothead, 0)).toBeGreaterThan(paceAt(closer, 0));
    expect(paceAt(hothead, 1)).toBeLessThan(paceAt(closer, 1));
    expect(paceAt(closer, 0.5)).toBeCloseTo(1, 6);
    expect(paceAt(closer, 7)).toBe(closer.race.endPace);
  });

  test('the rivals of a race are different people, street racers too', () => {
    const { sim, rivals } = race('midtown', 'checkpoint-midtown-loop');
    expect(new Set(rivals.map((r) => r.brain.character.id)).size).toBe(rivals.length);
    expect(courseLength(sim.missions.course)).toBeGreaterThan(1000);
    const racers = sim.ecs.query(RoamerBrainComponent).map((id) => sim.ecs.requireComponent(id, RoamerBrainComponent).personality);
    expect(new Set(racers).size).toBeGreaterThanOrEqual(4);
  });
});

describe('a rival nose to nose with the standing player', () => {
  for (const [level, mission, after] of [
    ['chicago', 'chicago-loop-circuit', 10.5],
    ['midtown', 'checkpoint-midtown-loop', 5],
    ['midtown', 'checkpoint-midtown-loop', 16],
  ] as const) {
    test(`backs off and goes round, in ${mission} after ${after} s`, () => {
      const { sim, rivals } = race(level, mission);
      const { brain, body } = rivals[after === 10.5 ? 1 : 0];
      for (let i = 0; i < after * 60; i++) sim.step(DT);
      const line = (sim.rivals as unknown as { cachedRibbon: { samples: { s: number; cx: number; cz: number; tx: number; tz: number; nx: number; nz: number }[] } }).cachedRibbon.samples;
      const at = line.findIndex((s) => s.s >= line[brain.ribbonSampleHint].s + 7);
      const { cx, cz, tx, tz, nx, nz } = line[at];
      const off = brain.currentLateralOffsetM;
      body.velocity.x = body.velocity.z = 0;
      sim.settleAtPose(cx + nx * off, cz + nz * off, Math.atan2(tx, tz), body.position.y + 0.2, false);
      const me = sim.vehicle.position;
      const from = { x: me.x, z: me.z };
      let sec = 0;
      while (sec < 40 && (body.position.x - me.x) * tx + (body.position.z - me.z) * tz < 8) {
        sim.step(DT);
        sec += DT;
      }
      // It took 25 s and more, and pushed the car some 30 m.
      expect(sec).toBeLessThan(14);
      expect(Math.hypot(me.x - from.x, me.z - from.z)).toBeLessThan(5);
    }, 30_000);
  }
});

describe('rivals coming at full speed on a car that stands on their line', () => {
  // The one minding racing cars and the one minding standing cars used to pick different sides, and they drove straight into it.
  test('go round it', () => {
    const { sim: first, rivals: grid } = race('midtown', 'checkpoint-east-side-dash');
    const samples = (first.rivals as unknown as { cachedRibbon: { samples: { s: number; cx: number; cz: number; tx: number; tz: number; nx: number; nz: number; y?: number }[] } }).cachedRibbon.samples;
    const sOf = (r: (typeof grid)[number]) => samples[r.brain.ribbonSampleHint].s;
    for (const after of [21, 51]) {
      const { sim, rivals } = race('midtown', 'checkpoint-east-side-dash');
      for (let i = 0; i < after * 60; i++) sim.step(DT);
      const front = rivals.reduce((a, b) => (sOf(b) > sOf(a) ? b : a));
      const at = samples.find((s) => s.s >= sOf(front) + 80)!;
      const off = front.brain.currentLateralOffsetM;
      sim.settleAtPose(at.cx + at.nx * off, at.cz + at.nz * off, Math.atan2(at.tx, at.tz), (at.y ?? front.body.position.y) + 0.2, false);
      const me = sim.vehicle.position;
      const from = { x: me.x, z: me.z };
      for (let i = 0; i < 20 * 60 && rivals.some((r) => sOf(r) < at.s + 12); i++) sim.step(DT);
      expect(rivals.every((r) => sOf(r) >= at.s + 12)).toBe(true);
      // It was 16 m and 14 m.
      expect(Math.hypot(me.x - from.x, me.z - from.z)).toBeLessThan(3);
    }
  }, 60_000);
});
