import { describe, expect, test } from 'bun:test';
import type { CatchUpHelp } from '@metro/content';
import { ActiveComponent, KinematicBodyComponent, RoamerBrainComponent, SteeringComponent } from '@metro/sim/ecs/components';
import { copHelp } from '@metro/sim/ecs/police/copHelp';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { DIFFICULTY_LEVELS, difficultyLevel } from '@metro/sim/game/content/difficulty';
import { helpFor, NO_HELP } from '@metro/sim/game/help';
import { Simulation } from '@metro/sim/sim/Simulation';
import { MIDTOWN_LEVEL } from './midtown';

const RULE: CatchUpHelp = { fromM: 100, fullM: 200, engine: 0.2, grip: 0.1, topSpeed: 0.05 };
const unseen = () => false;

describe('help for a driver far behind', () => {
  test('grows with the distance, and is never more than the file says', () => {
    expect(helpFor(RULE, 100, unseen)).toBe(NO_HELP);
    expect(helpFor(RULE, -300, unseen)).toBe(NO_HELP);
    const [some, more, all, farther] = [120, 160, 200, 900].map((m) => helpFor(RULE, m, unseen));
    expect(some.engine).toBeGreaterThan(1);
    expect(more.engine).toBeGreaterThan(some.engine);
    expect(all).toEqual({ engine: 1.2, grip: 1.1, topSpeed: 1.05 });
    expect(farther).toEqual(all);
  });

  test('is gone in the player\'s view, and nobody looks for who is near', () => {
    expect(helpFor(RULE, 900, () => true)).toBe(NO_HELP);
    expect(helpFor(RULE, 50, () => { throw new Error('looked'); })).toBe(NO_HELP);
  });

  test('starts at the same distance for a kind of driver on every difficulty', () => {
    for (const who of ['rivals', 'racers', 'police'] as const) expect(new Set(DIFFICULTY_LEVELS.map((l) => l.help[who].fromM)).size).toBe(1);
  });
});

describe('a cop', () => {
  const city = { spatialGrid: { near: () => [] } } as never;
  const state = (over: object = {}) => ({ step: { felt: true, player: { position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: -30 } }, ...over }, difficulty: 'normal', frustum: null }) as never;
  const chasing = (over: object = {}) => ({ chasing: true, cutNode: -1, roadblock: null, wrecked: false, ...over }) as never;
  const at = (z: number) => ({ x: 0, y: 0, z });
  const most = 1 + difficultyLevel('normal').help.police.engine;

  test('gets it far behind a player the police see', () => {
    expect(copHelp(city, state(), chasing(), at(600)).engine).toBeCloseTo(most, 6);
  });

  test('not ahead of them, near them, or with nobody seeing them', () => {
    expect(copHelp(city, state(), chasing(), at(-600))).toBe(NO_HELP);
    expect(copHelp(city, state(), chasing(), at(60))).toBe(NO_HELP);
    expect(copHelp(city, state({ felt: false }), chasing(), at(600))).toBe(NO_HELP);
  });

  test('not on its way to cut them off, in a roadblock, off the chase or wrecked', () => {
    for (const job of [{ cutNode: 4 }, { roadblock: {} }, { chasing: false }, { wrecked: true }]) expect(copHelp(city, state(), chasing(job), at(600))).toBe(NO_HELP);
  });
});

describe('a street racer', () => {
  test('gets it only against the player, far behind and out of sight', () => {
    const sim = new Simulation({ level: MIDTOWN_LEVEL, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.leaveEvent();
    sim.step(1 / 60);
    const ids = sim.ecs.query(RoamerBrainComponent, KinematicBodyComponent, ActiveComponent).filter((id) => sim.ecs.requireComponent(id, ActiveComponent).active);
    const boosts = () => ids.map((id) => sim.ecs.requireComponent(id, SteeringComponent).engineBoost);
    const [id] = ids;
    const { body } = sim.ecs.requireComponent(id, KinematicBodyComponent);
    // Side by side, they start; then the player is put far ahead.
    sim.settleAtPose(body.position.x + 6, body.position.z, body.headingRad);
    expect(sim.roamers.triggerChallenge(sim.ecs)).toBe(true);
    const challenge = sim.getRoamerChallenge()!;
    const racer = ids.indexOf(challenge.roamerEntity);
    sim.step(1 / 60);
    expect(boosts().every((b) => b === 1)).toBe(true);
    const from = sim.ecs.requireComponent(challenge.roamerEntity, KinematicBodyComponent).body.position;
    const farM = Math.hypot(challenge.finishX - from.x, challenge.finishZ - from.z);
    const share = Math.max(0, 1 - 40 / farM);
    sim.settleAtPose(from.x + (challenge.finishX - from.x) * share, from.z + (challenge.finishZ - from.z) * share, 0);
    sim.setBubbleView({ camX: sim.vehicle.position.x, camZ: sim.vehicle.position.z, fwdX: challenge.finishX - from.x, fwdZ: challenge.finishZ - from.z, cosHalfFov: 0.6, fogRangeM: 520 }, 'noon', 1);
    sim.step(1 / 60);
    boosts().forEach((b, i) => (i === racer ? expect(b).toBeGreaterThan(1) : expect(b).toBe(1)));
  });
});
