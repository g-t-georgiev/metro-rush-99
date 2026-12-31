import { describe, expect, test } from 'bun:test';
import { DIFFICULTY_TIERS, type DifficultyTier } from '@metro/content';
import { vehicleHeading } from '@metro/sim/sim/aiDriver';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { policeTuningFor } from '@metro/sim/game/content/policeTuning';
import { type FrontMove, meetingWith, secLeftAfterSwing } from '@metro/sim/game/policeFront';
import { Simulation } from '@metro/sim/sim/Simulation';
import { MIDTOWN_LEVEL } from './midtown';

const DT = 1 / 60;
const { front } = policeTuningFor('normal');

interface Seen {
  moves: FrontMove[];
  /** How far ahead of the player and to their right it was when it stood across the street, and how far off square to it. */
  stood: { alongM: number; rightM: number; nose: number } | null;
  /** Whether it ever turned its back to the player while still ahead of them. */
  turnedAway: boolean;
  /** How far to the side it was as the player came past, and whether it then went after them. */
  passedM: number | null;
  followed: boolean;
}

/** The player drives north along an avenue at `ms`, and a cop on the chase comes south, `gapM` away, in its own lane. */
function meet(ms: number, gapM: number, heat: number, tier: DifficultyTier = 'normal'): Seen {
  const sim = new Simulation({ level: MIDTOWN_LEVEL, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.setDifficulty(tier);
  sim.leaveEvent();
  const { vehicle: me, police: { state, control } } = sim;
  sim.settleAtPose(-27, 235, 0, undefined, false);
  const [id, ...others] = sim.ecs.query(PoliceBrainComponent);
  const kin = sim.ecs.requireComponent(id, KinematicBodyComponent);
  const brain = sim.ecs.requireComponent(id, PoliceBrainComponent);
  const alone = () => others.forEach((other) => void (sim.ecs.requireComponent(other, ActiveComponent).active = false));
  alone();
  sim.step(DT);
  Object.assign(kin.body.position, { x: -33, z: 235 - gapM });
  kin.body.headingRad = Math.PI;
  sim.step(DT);
  control.chase.join(sim.ecs, id, 'seen');
  me.velocity.z = -ms;
  kin.body.velocity.z = 24;
  const seen: Seen = { moves: [], stood: null, turnedAway: false, passedM: null, followed: false };
  for (let i = 0; i < 60 * 14; i++) {
    alone();
    state.heatLevel = heat;
    state.chaseAgeSec = state.tuning.heat.afterSec[heat - 2] + 1;
    state.roadblockRestSec = 9;
    const past = seen.passedM !== null;
    sim.setPlayerInput({ throttle: me.forwardSpeedMs < ms && !(past && me.position.z < -150) ? 0.8 : 0, brake: 0, steer: 0, handbrake: false });
    sim.step(DT);
    if (brain.front !== seen.moves[seen.moves.length - 1]) seen.moves.push(brain.front);
    const alongM = me.position.z - kin.body.position.z;
    const nose = Math.cos(vehicleHeading(kin.vehicle!));
    const rightM = kin.body.position.x - me.position.x;
    if (brain.frontStands && !seen.stood) seen.stood = { alongM, rightM, nose };
    if (alongM > 6 && nose > 0.5) seen.turnedAway = true;
    if (alongM < 0 && !past) seen.passedM = rightM;
    if (past && nose > 0.7 && kin.body.velocity.z < -5) seen.followed = true;
  }
  return seen;
}

describe('a cop who comes at the player from the front', () => {
  test('stands across the street in time to be seen, with time enough', () => {
    for (const [ms, gapM] of [[12, 120], [12, 200], [20, 200], [28, 200], [34, 200]]) {
      const { stood, turnedAway, moves } = meet(ms, gapM, 2);
      expect(moves).toContain('swing');
      // The player can still stop.
      expect(stood!.alongM).toBeGreaterThan(20);
      expect(stood!.alongM / ms).toBeGreaterThan(front.readySec);
      expect(Math.abs(stood!.nose)).toBeLessThan(0.45);
      expect(Math.abs(stood!.rightM)).toBeLessThan(2.5);
      expect(turnedAway).toBe(false);
    }
  });

  test('without that time it brakes in its lane at heat 2, and goes after the player once they are past', () => {
    for (const ms of [20, 28, 34]) {
      const seen = meet(ms, 60, 2);
      expect(seen.moves).toContain('hold');
      expect(seen.moves).not.toContain('ram');
      expect(seen.turnedAway).toBe(false);
      expect(seen.passedM!).toBeLessThan(-3);
      expect(seen.followed).toBe(true);
    }
  });

  test('and goes straight for them at heat 3', () => {
    const seen = meet(28, 60, 3);
    expect(seen.moves).toContain('ram');
    expect(seen.turnedAway).toBe(false);
  });

  test('at heat 1 all is as it was', () => {
    expect(meet(20, 120, 1).moves).toEqual(['none']);
  });

  test('a rewind puts the move back', () => {
    const sim = new Simulation({ level: MIDTOWN_LEVEL, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.leaveEvent();
    const [id] = sim.ecs.query(PoliceBrainComponent);
    const brain = sim.ecs.requireComponent(id, PoliceBrainComponent);
    // Nobody minds the player, so nobody decides anything afresh.
    for (let i = 0; i < 120; i++) sim.step(DT);
    Object.assign(brain, { front: 'swing', frontTurning: true });
    expect(sim.beginRewind()).toBe(true);
    for (let i = 0; i < 40; i++) sim.stepRewind(DT);
    expect([brain.front, brain.frontTurning]).toEqual(['none', false]);
  });
});

describe('the meeting', () => {
  const player = { x: 0, z: 0, dirX: 0, dirZ: -1, speedMs: 20 };

  test('is with cars ahead that come the other way', () => {
    expect(meetingWith(player, -3, -100, 0, 20, front)).toMatchObject({ alongM: 100, ownMs: 20, meetSec: 2.5 });
    // Behind, driving away, standing, crossing, on another street, too far off.
    for (const [x, z, vx, vz] of [[0, 50, 0, -30], [0, -50, 0, -20], [0, -50, 0, 0], [0, -50, 20, 5], [-60, -100, 0, 20], [0, -front.fromM - 5, 0, 20]])
      expect(meetingWith(player, x, z, vx, vz, front)).toBeNull();
  });

  test('leaves less time the nearer and the faster they are', () => {
    const left = (alongM: number, ownMs: number, playerMs: number) => secLeftAfterSwing({ alongM, rightM: 0, ownMs, meetSec: 0 }, playerMs, front);
    expect(left(150, 20, 20)).toBeGreaterThan(left(100, 20, 20));
    expect(left(150, 20, 20)).toBeGreaterThan(left(150, 30, 20));
    expect(left(150, 20, 20)).toBeGreaterThan(left(150, 20, 30));
  });

  test('is there on every difficulty, with a part for each heat', () => {
    for (const tier of DIFFICULTY_TIERS) {
      const { front: numbers, team } = policeTuningFor(tier);
      expect(numbers.minHeat).toBe(team.minHeat);
      expect(numbers.fromM).toBeGreaterThan(team.rangeM);
    }
  });
});
