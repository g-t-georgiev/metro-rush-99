import { describe, expect, test } from 'bun:test';
import type { Level } from '@metro/content';
import { KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { policeTuningFor } from '@metro/sim/game/content/policeTuning';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
const level = getLevel('midtown-classic')!;

function start(kind: string, change: Partial<Level['missions'][number]> = {}): Simulation {
  const missions = level.missions.map((m) => (m.kind === kind ? { ...m, ...change } : m));
  const sim = new Simulation({ level: { ...level, missions }, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.roamers.enabled = false;
  sim.startMission(missions.find((m) => m.kind === kind)!.id);
  sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
  sim.step(DT);
  return sim;
}

/** A cop beside the player's racing car for two seconds, far over any limit: does it give chase? */
function noticed(sim: Simulation): boolean {
  const [cop] = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent);
  const { position, velocity } = sim.vehicle;
  const at = { ...position };
  for (let i = 0; i < 120; i++) {
    Object.assign(position, at);
    Object.assign(velocity, { x: 0, y: 0, z: -45 });
    Object.assign(sim.ecs.requireComponent(cop, KinematicBodyComponent).body.position, { x: at.x + 6, y: at.y, z: at.z });
    sim.step(DT);
    if (sim.police.anyChasing) return true;
  }
  return false;
}

describe('what a mission says about the police', () => {
  test('nobody minds a race on closed streets, everybody does on open ones', () => {
    expect(noticed(start('circuit'))).toBe(false);
    expect(noticed(start('blitz'))).toBe(true);
    expect(noticed(start('blitz', { police: 'off' }))).toBe(false);
  });

  test('once the race is over they are back at work', () => {
    const sim = start('circuit');
    expect(noticed(sim)).toBe(false);
    sim.missions.restore({ ...sim.missions.snapshot(), status: 'failed' });
    // Not from the first moment: the player is still fast from the race.
    expect(noticed(sim)).toBe(false);
    for (let t = 2; t < sim.police.tuning.notice.afterEventSec; t += DT) sim.step(DT);
    expect(noticed(sim)).toBe(true);
  });

  test('police a step harder than the player chose, while the mission runs and no harder than the hardest', () => {
    const sim = start('blitz', { policeShift: 1 });
    const levels = () => {
      sim.step(DT);
      return [sim.police.difficulty, sim.police.tuning === policeTuningFor(sim.police.state.difficulty), sim.police.state.difficulty];
    };
    sim.setDifficulty('easy');
    expect(levels()).toEqual(['easy', true, 'normal']);
    sim.setDifficulty('hard');
    expect(levels()).toEqual(['hard', true, 'hard']);
    sim.setDifficulty('normal');
    expect(levels()).toEqual(['normal', true, 'hard']);
    sim.startMission('cruise-free-roam');
    expect(levels()).toEqual(['normal', true, 'normal']);
  });
});
