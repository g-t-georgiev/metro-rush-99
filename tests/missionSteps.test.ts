import { beforeEach, describe, expect, test } from 'bun:test';
import { ContentFormat, missionMarkers, parseContent, renameMissionMarkers, stepListFaults } from '@metro/content';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import type { StaticCollider } from '@metro/sim/engine/physics';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { runKey } from '@metro/sim/game/mission/stages';
import { emptyWorldState, MissionManager, missionsFromLevel, type MissionWorldState } from '@metro/sim/game/missions';
import { isSpotVisibleToPlayer } from '@metro/sim/game/trafficBubble';
import { Simulation } from '@metro/sim/sim/Simulation';
import { type KeyValueStore, PROGRESS_STORAGE_KEY, ProgressionService } from '../src/game/services/ProgressionService';

const DT = 1 / 60;
const FWD = { x: 0, y: 0, z: -1 };
const level = getLevel('midtown')!;
const ID = 'steps-hot-cargo';
const written = level.missions.find((m) => m.id === ID)!;
const missions = missionsFromLevel(level);
const job = missions.find((m) => m.id === ID)!;

const director = () => {
  const m = new MissionManager(missions);
  m.startMissionById(ID, 0);
  return m;
};
const step = (m: MissionManager, pos = { x: 0, z: 0 }, world: Partial<MissionWorldState> = {}, sec = DT) =>
  m.step({ x: pos.x, y: 0, z: pos.z }, FWD, 0, sec, true, false, { ...emptyWorldState(), ...world });
/** Through every gate of the first step. */
const deliver = (m: MissionManager) => {
  for (const cp of m.getCurrentMission().checkpoints) step(m, cp);
};
/** Nobody after the player for long enough. */
const getAway = (m: MissionManager) => {
  for (let t = 0; t < 40 && m.state === 'active'; t++) step(m, undefined, {}, 0.5);
};

describe('a mission of several steps, as written', () => {
  const faults = (change: object) => stepListFaults({ ...written, ...change } as typeof written);
  const steps = written.steps!;

  test('the one in Midtown is in order', () => {
    expect(faults({})).toEqual([]);
    expect(missionMarkers(written)).toEqual(['start-west-side', 'cp-circuit-south', 'cp-circuit-east', 'start-hot-cargo-getaway']);
  });

  test('what does not belong together is refused', () => {
    expect(faults({ steps: undefined })[0]).toContain('needs its steps');
    expect(faults({ kind: 'delivery' })[0]).toContain('only missions of the kind "steps"');
    expect(faults({ timeLimitSec: 60, rivals: true })).toEqual(['"rivals" belongs in a step\'s own blocks', '"timeLimitSec" belongs in a step\'s own blocks']);
    expect(faults({ steps: [steps[0], { ...steps[1], id: steps[0].id }] })).toEqual(['duplicate step id "drops"']);
    expect(faults({ steps: [steps[0], { ...steps[1], start: undefined }] })[0]).toContain('needs a start of its own');
    expect(faults({ steps: [{ ...steps[0], start: 'start-west-side' }, steps[1]] })[0]).toContain('starts where the mission does');
    expect(faults({ steps: [{ ...steps[0], goals: [{ type: 'gates', checkpoints: ['cp-race-east'], laps: 2, loop: true }] }, steps[1]] })[0]).toContain('cannot be a circuit');
  });

  test('a file that names a missing marker, or clashing blocks in a step, says where', () => {
    const read = (change: (s: typeof steps) => unknown) => {
      const doc = { ...level, missions: [{ ...written, steps: change(steps) }] };
      const result = parseContent(doc, 'x.json', ContentFormat.Level);
      return result.ok ? [] : result.errors;
    };
    expect(read((s) => s)).toEqual([]);
    expect(read((s) => [s[0], { ...s[1], start: 'nowhere' }]).join()).toContain('missions[0].steps[1]: no marker "nowhere"');
    expect(read((s) => [s[0], { ...s[1], goals: [...s[1].goals, { type: 'lose-police' }] }]).join()).toContain('missions[0].steps[1]: "lose-police" is there twice');
  });

  test('renaming a marker reaches every step', () => {
    const renamed = renameMissionMarkers(written, (id) => `${id}-2`);
    expect(missionMarkers(renamed)).toEqual(missionMarkers(written).map((id) => `${id}-2`));
    expect(renameMissionMarkers(renamed, (id) => id.slice(0, -2))).toEqual(written);
  });
});

describe('driving it', () => {
  test('one step at a time: the next runs at once, with its own clock, limits and words', () => {
    const m = director();
    const done: string[] = [];
    m.onStepCompleted = (a, b) => done.push(`${a.stage!.id}>${b.stage!.id}`);
    const won: (boolean | null)[] = [null];
    m.onMissionCompleted = (mission, _sec, _smashed, first) => {
      expect(mission.id).toBe(ID);
      won[0] = first;
    };
    expect(m.getHudState(job.spawn, FWD)).toMatchObject({ kind: 'delivery', stage: { index: 0, count: 2 }, totalCheckpoints: 2 });
    step(m, undefined, { damageTaken: 10 });
    deliver(m);
    expect(done).toEqual(['drops>getaway']);
    expect([m.state, m.elapsed, won[0]]).toEqual(['active', 0, null]);
    expect(m.takeEnteredStep()).toBe(true);
    expect(m.takeEnteredStep()).toBe(false);
    expect(m.getHudState(job.spawn, FWD)).toMatchObject({ kind: 'escape', stage: { index: 1, title: 'Shake off the police' }, totalCheckpoints: 0, targetPosition: null });
    getAway(m);
    expect([m.state, won[0]]).toEqual(['completed', true]);
    expect(done).toHaveLength(1);
  });

  test('a failed step is tried again from its own start; a finished mission from the first', () => {
    const m = director();
    deliver(m);
    m.step({ x: 0, y: 0, z: 0 }, FWD, 0, DT, true, true);
    expect(m.state).toBe('failed');
    const again = m.retry(0);
    expect([again.stage!.id, m.state]).toEqual(['getaway', 'idle']);
    expect(again.spawn).toEqual(job.stages![1].spawn);
    step(m);
    getAway(m);
    expect(m.state).toBe('completed');
    expect(m.retry(0).stage!.id).toBe('drops');
  });

  test('a race as a step only counts when it is won', () => {
    const blocks = job.stages![0].blocks!;
    const race = { ...job.stages![0], hasRivals: true, blocks: { ...blocks, scene: { ...blocks.scene, rivals: true } } };
    const drive = (place: number) => {
      const m = new MissionManager([{ ...job, stages: [race, job.stages![1]] }]);
      m.startMissionById(ID, 0);
      m.setRaceStandings(place, 4);
      const won: (boolean | null)[] = [null];
      m.onMissionCompleted = (_m, _t, _s, w) => (won[0] = w);
      deliver(m);
      return [m.getCurrentMission().stage!.id, m.state, won[0]];
    };
    expect(drive(1)).toEqual(['getaway', 'active', null]);
    expect(drive(2)).toEqual(['drops', 'completed', false]);
  });

  test('a snapshot brings the step back', () => {
    const a = director();
    deliver(a);
    step(a, undefined, {}, 0.5);
    const b = new MissionManager(missions);
    b.restore(a.snapshot());
    expect(b.snapshot()).toEqual(a.snapshot());
    expect(b.getCurrentMission().stage!.id).toBe('getaway');
  });
});

describe('finished steps are saved', () => {
  const memoryStore = (): KeyValueStore & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
  };

  test('and the mission goes on from there another day, until it is won', () => {
    const store = memoryStore();
    const p = new ProgressionService(store);
    expect(p.nextStep(job)).toBe('drops');
    p.recordStep(ID, 'drops');

    const later = new ProgressionService(store);
    expect([later.isStepDone(ID, 'drops'), later.nextStep(job), later.missionWins]).toEqual([true, 'getaway', 0]);
    const m = new MissionManager(missions);
    m.resumeAt = (mission) => later.nextStep(mission);
    m.startMissionById(ID, 0);
    expect(m.getCurrentMission().stage!.id).toBe('getaway');

    expect(later.recordWin(ID, 'escape')).toBe(true);
    later.forgetSteps(ID);
    expect(new ProgressionService(store).nextStep(job)).toBe('drops');
    expect(new ProgressionService(store).missionWins).toBe(1);
  });

  test('a step that is gone from the city does no harm, nor does a broken save', () => {
    const store = memoryStore();
    store.data.set(PROGRESS_STORAGE_KEY, JSON.stringify({ wonMissions: ['blitz-harbor-dash'], steps: { [ID]: ['old-step', 7], other: 'x' } }));
    const p = new ProgressionService(store);
    expect([p.nextStep(job), p.missionWins]).toEqual(['drops', 1]);
  });
});

describe('in the city', () => {
  let sim: Simulation;
  const run = (sec: number, each?: () => void) => {
    for (let t = 0; t < sec; t += DT) {
      each?.();
      sim.step(DT);
    }
  };
  const cops = () => sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent, ActiveComponent);
  const chasing = () => cops().filter((id) => sim.ecs.requireComponent(id, PoliceBrainComponent).chasing).length;
  /** Drives the car through the gate it is on. */
  const passGate = () => {
    const { gates } = sim.missions.course;
    const { x, z, nx, nz } = gates[sim.missions.snapshot().checkpointIndex];
    sim.settleAtPose(x - nx * 8, z - nz * 8, Math.atan2(-nx, -nz));
    sim.vehicle.velocity.x = nx * 20;
    sim.vehicle.velocity.z = nz * 20;
    const at = sim.missions.snapshot();
    run(2);
    expect([sim.missions.snapshot().checkpointIndex, sim.missions.snapshot().stepId]).not.toEqual([at.checkpointIndex, at.stepId]);
  };

  beforeEach(() => {
    sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.startMission(ID);
    sim.setPlayerInput({ throttle: 0.2, brake: 0, steer: 0, handbrake: false });
    run(0.2);
  });

  test('driving straight on keeps the car as it is, the cops come from out of sight, and no rewind leads back', () => {
    sim.vehicle.health = 70;
    passGate();
    const scratch: StaticCollider[] = [];
    let jumps = 0;
    const seenJumps: string[] = [];
    const last = new Map<number, { x: number; z: number }>();
    const nearest = new Map<number, number>();
    const watch = () => {
      const { x: px, z: pz } = sim.vehicle.position;
      for (const id of cops()) {
        const { x, z } = sim.ecs.requireComponent(id, KinematicBodyComponent).body.position;
        const from = last.get(id);
        last.set(id, { x, z });
        if (sim.ecs.requireComponent(id, PoliceBrainComponent).chasing) nearest.set(id, Math.min(nearest.get(id) ?? Infinity, Math.hypot(x - px, z - pz)));
        if (!from || Math.hypot(x - from.x, z - from.z) < 5) continue;
        jumps++;
        for (const p of [from, { x, z }]) if (isSpotVisibleToPlayer(sim.city, null, px, pz, p.x, p.z, scratch)) seenJumps.push(`${id}`);
      }
    };
    passGate();
    expect(sim.missions.getCurrentMission().stage!.id).toBe('getaway');
    expect(sim.vehicle.health).toBeLessThanOrEqual(70);
    expect(sim.vehicle.health).toBeGreaterThan(0);
    // It is where it drove to, not on the step's own start.
    const { spawn } = sim.missions.getCurrentMission();
    expect(Math.hypot(sim.vehicle.position.x - spawn.x, sim.vehicle.position.z - spawn.z)).toBeGreaterThan(20);

    run(8, watch);
    expect(chasing()).toBeGreaterThanOrEqual(3);
    expect(jumps).toBeGreaterThan(0);
    expect(seenJumps).toEqual([]);
    // Every one of them has been close, not only told to come.
    const { maxM } = sim.police.tuning.escape.onRoad;
    expect([...nearest.values()].filter((m) => m <= maxM).length).toBeGreaterThanOrEqual(3);

    sim.beginRewind();
    for (let i = 0; i < 600; i++) sim.stepRewind(DT);
    sim.resumeRewind();
    expect(sim.missions.snapshot().stepId).toBe('getaway');
  }, 30_000);

  test('stopping after a step: free roam from where the car is, and the mission goes on at the next step', () => {
    const p = new ProgressionService({ getItem: () => null, setItem: () => {} });
    sim.missions.resumeAt = (m) => p.nextStep(m);
    sim.missions.onStepCompleted = (done) => p.recordStep(done.id, done.stage!.id);
    passGate();
    passGate();
    const { x, z } = sim.vehicle.position;
    sim.leaveEvent();
    expect(sim.missions.getCurrentMission()).toBe(sim.missions.freeRoam);
    expect([sim.vehicle.position.x, sim.vehicle.position.z]).toEqual([x, z]);
    expect(p.isStepDone(ID, 'drops')).toBe(true);
    sim.startMission(ID);
    expect(sim.missions.getCurrentMission().stage!.id).toBe('getaway');
  }, 30_000);

  describe('a getaway that ends before a cop has seen the player', () => {
    /** Cops put near the player to chase while the city runs for `sec`; patrols that move along with the player are not. */
    const placedFor = (sec: number) => {
      const last = new Map<number, { x: number; z: number }>();
      let placed = 0;
      run(sec, () => {
        for (const id of cops()) {
          const { x, z } = sim.ecs.requireComponent(id, KinematicBodyComponent).body.position;
          const from = last.get(id);
          if (from && Math.hypot(x - from.x, z - from.z) > 5 && sim.ecs.requireComponent(id, PoliceBrainComponent).chasing) placed++;
          last.set(id, { x, z });
        }
      });
      return placed;
    };
    /** Its cops are told of the player, but none is near enough to see the car. */
    const intoTheGetaway = () => {
      passGate();
      passGate();
      run(1);
      expect(sim.missions.getCurrentMission().stage!.id).toBe('getaway');
      sim.police.escape!.toldSec = 12;
    };
    /** `sec` has to be longer than cops in free roam look for a player nobody sees. */
    const overFor = (sec: number) => {
      // Out of everybody's sight from here on.
      const spots = sim.city.roadGraph.nodes.filter((n) => (n.y ?? 0) === 0 && cops().every((id) => Math.hypot(n.x - sim.ecs.requireComponent(id, KinematicBodyComponent).body.position.x, n.z - sim.ecs.requireComponent(id, KinematicBodyComponent).body.position.z) > 400));
      sim.settleAtPose(spots[0].x, spots[0].z, 0);
      sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
      const placed = placedFor(sec);
      return { placed, chasing: chasing() };
    };

    test('left: the police go back to the usual rules', () => {
      intoTheGetaway();
      sim.leaveEvent();
      expect(overFor(20)).toEqual({ placed: 0, chasing: 0 });
    }, 30_000);

    test('failed: the same', () => {
      intoTheGetaway();
      sim.missions.step(sim.vehicle.position, FWD, 0, DT, true, true);
      expect(sim.missions.state).toBe('failed');
      expect(overFor(20)).toEqual({ placed: 0, chasing: 0 });
    }, 30_000);

    test('tried again: its cops are there again', () => {
      intoTheGetaway();
      sim.leaveEvent();
      run(1);
      sim.missions.resumeAt = () => 'getaway';
      sim.startMission(ID);
      sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
      run(1);
      expect(chasing()).toBeGreaterThanOrEqual(3);
    }, 30_000);

    test('failed and rewound: it is running again, cops and all', () => {
      intoTheGetaway();
      run(2);
      const { escape } = sim.police;
      sim.missions.step(sim.vehicle.position, FWD, 0, DT, true, true);
      run(0.5);
      expect(sim.missions.state).toBe('failed');
      sim.beginRewind();
      for (let i = 0; i < 90; i++) sim.stepRewind(DT);
      sim.resumeRewind();
      run(0.1);
      expect([sim.missions.state, sim.missions.getCurrentMission().stage!.id]).toEqual(['active', 'getaway']);
      expect(sim.police.escapeNow(sim.ecs)).toBe(escape);
      expect(chasing()).toBeGreaterThanOrEqual(3);
    }, 30_000);
  });

  test('coming back to it later starts at its own start, in a repaired car, with the cops behind the line', () => {
    sim.vehicle.health = 40;
    sim.missions.resumeAt = () => 'getaway';
    const m = sim.startMission(ID);
    expect([m.stage!.id, sim.vehicle.health]).toEqual(['getaway', 100]);
    expect(Math.hypot(sim.vehicle.position.x - m.spawn.x, sim.vehicle.position.z - m.spawn.z)).toBeLessThan(0.1);
    expect(chasing()).toBe(0);
    sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
    run(1);
    expect(chasing()).toBeGreaterThanOrEqual(3);
  });

  test('both steps count as one thing driven each', () => {
    expect(job.stages!.map(runKey)).toEqual([`${ID}/drops`, `${ID}/getaway`]);
  });
});
