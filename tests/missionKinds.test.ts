import { describe, expect, test } from 'bun:test';
import { ContentFormat, parseContent } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import {
  emptyWorldState,
  ESCAPE_BUST_SEC,
  MissionDefinition,
  MissionManager,
  MissionWorldState,
  missionsFromLevel,
  TAIL_LOST_SEC,
  TAIL_SPOTTED_SEC,
} from '@metro/sim/game/missions';
import { CRASH_DELTA_V, StuntMeter } from '@metro/sim/game/stuntScore';
import { PoliceBrainComponent, TailTargetComponent, KinematicBodyComponent, ActiveComponent } from '@metro/sim/ecs/components';
import { Simulation } from '@metro/sim/sim/Simulation';

const FWD = { x: 0, y: 0, z: -1 };
const DT = 1 / 60;
const ORIGIN = { x: 0, y: 0, z: 0 };

const base: Omit<MissionDefinition, 'id' | 'kind'> = {
  title: 'Test',
  subtitle: '',
  spawn: { x: 0, y: 0.6, z: 0, yawRad: 0 },
  checkpoints: [],
  timeLimitSec: 600,
};

function manager(def: Partial<MissionDefinition> & Pick<MissionDefinition, 'kind'>): MissionManager {
  const m = new MissionManager([{ ...base, id: 'm', ...def } as MissionDefinition]);
  m.startMissionById('m', 0);
  return m;
}

function run(m: MissionManager, seconds: number, world: Partial<MissionWorldState> = {}, pos = ORIGIN): void {
  const w = { ...emptyWorldState(), ...world };
  for (let i = 0; i < Math.round(seconds / DT); i++) m.step(pos, FWD, 0, DT, true, false, w);
}

const hud = (m: MissionManager) => m.getHudState(ORIGIN, FWD);

describe('delivery', () => {
  const stops = [{ x: 100, z: 0, radius: 10, label: 'Drop' }];

  test('damage cracks the cargo by the mission fragility', () => {
    const m = manager({ kind: 'delivery', checkpoints: stops, fragility: 2 });
    run(m, DT, { damageTaken: 10 });
    expect(hud(m).objective).toMatchObject({ label: 'Cargo', value: '80%' });
  });

  test('broken cargo fails the run; arriving with it delivers', () => {
    const broken = manager({ kind: 'delivery', checkpoints: stops, fragility: 2 });
    run(broken, DT, { damageTaken: 60 });
    expect(hud(broken)).toMatchObject({ status: 'failed', failReason: 'cargo' });

    const ok = manager({ kind: 'delivery', checkpoints: stops });
    run(ok, DT, {}, { x: 100, y: 0, z: 0 });
    expect(hud(ok).status).toBe('completed');
  });

  test('a wreck counts as lost cargo', () => {
    const m = manager({ kind: 'delivery', checkpoints: stops });
    m.step(ORIGIN, FWD, 0, DT, true, true);
    expect(hud(m)).toMatchObject({ status: 'failed', failReason: 'cargo' });
  });
});

describe('stunt', () => {
  test('points add up to the target score', () => {
    const m = manager({ kind: 'stunt', targetScore: 100 });
    run(m, 0.5, { stuntPoints: 1 });
    expect(hud(m).status).toBe('active');
    expect(hud(m).targetPosition).toBeNull();
    run(m, 2, { stuntPoints: 1 });
    expect(hud(m).status).toBe('completed');
  });

  test('air time scores after the first moments, and a long jump lands a bonus', () => {
    const meter = new StuntMeter();
    let points = 0;
    for (let i = 0; i < 12; i++) points += meter.step({ airborne: true, drifting: false, speedMs: 20, impactDeltaV: 0 }, DT);
    expect(points).toBe(0); // a bump in the road
    for (let i = 0; i < 60; i++) points += meter.step({ airborne: true, drifting: false, speedMs: 20, impactDeltaV: 0 }, DT);
    const inAir = points;
    expect(inAir).toBeGreaterThan(100);
    points += meter.step({ airborne: false, drifting: false, speedMs: 20, impactDeltaV: 0 }, DT);
    expect(points - inAir).toBeGreaterThan(100); // landing bonus for 1.2 s of air
  });

  test('drifting grows the chain multiplier and a crash ends it', () => {
    const meter = new StuntMeter();
    for (let i = 0; i < 240; i++) meter.step({ airborne: false, drifting: true, speedMs: 20, impactDeltaV: 0 }, DT);
    expect(meter.multiplier).toBeCloseTo(2, 1);
    expect(meter.step({ airborne: false, drifting: true, speedMs: 20, impactDeltaV: CRASH_DELTA_V + 1 }, DT)).toBe(0);
    expect(meter.multiplier).toBe(1);
  });
});

describe('escape', () => {
  test('a cop on a slow player for long enough makes the arrest', () => {
    const m = manager({ kind: 'escape', escapeSec: 10 });
    run(m, ESCAPE_BUST_SEC - 0.5, { copsChasing: 2, copClose: true });
    expect(hud(m).status).toBe('active');
    expect(hud(m).objective?.label).toBe('Busted in');
    run(m, 0.6, { copsChasing: 2, copClose: true });
    expect(hud(m)).toMatchObject({ status: 'failed', failReason: 'busted' });
  });

  test('lying low with no cop chasing wins, but not in the first seconds', () => {
    const m = manager({ kind: 'escape', escapeSec: 5 });
    run(m, 2, { copsChasing: 0 });
    expect(hud(m).objective?.label).toBe('Wanted');
    run(m, 4, { copsChasing: 1 });
    run(m, 4.9, { copsChasing: 0 });
    expect(hud(m).status).toBe('active');
    run(m, 0.2, { copsChasing: 0 });
    expect(hud(m).status).toBe('completed');
  });
});

describe('tail', () => {
  const tail = { prefab: 'traffic_marquis_plum', start: { x: 0, z: -30, yawRad: 0 }, speedMs: 14, maxDistanceM: 90, minDistanceM: 14 };
  const stops = [
    { x: 0, z: -200, radius: 15, label: 'A' },
    { x: 200, z: -200, radius: 15, label: 'B' },
  ];
  const at = (z: number, stopIndex = 0, arrived = false) => ({ tailTarget: { x: 0, z, stopIndex, arrived } });

  test('the HUD target is the car, not its stop', () => {
    const m = manager({ kind: 'tail', tail, checkpoints: stops });
    run(m, DT, at(-40));
    const h = hud(m);
    expect(h.targetPosition).toEqual({ x: 0, y: 0, z: -40 });
    expect(h.targetLabel).toBe('Tail them to A');
  });

  test('dropping too far back loses them', () => {
    const m = manager({ kind: 'tail', tail, checkpoints: stops });
    run(m, TAIL_LOST_SEC - 0.5, at(-120));
    expect(hud(m).status).toBe('active');
    run(m, 0.6, at(-120));
    expect(hud(m)).toMatchObject({ status: 'failed', failReason: 'lost' });
  });

  test('riding their bumper gets you spotted', () => {
    const m = manager({ kind: 'tail', tail, checkpoints: stops });
    run(m, TAIL_SPOTTED_SEC + 0.1, at(-8));
    expect(hud(m)).toMatchObject({ status: 'failed', failReason: 'spotted' });
  });

  test('following them to their last stop completes the mission', () => {
    const m = manager({ kind: 'tail', tail, checkpoints: stops });
    run(m, 1, at(-40, 1));
    expect(hud(m).checkpointIndex).toBe(1);
    run(m, DT, at(-40, 2, true));
    expect(hud(m).status).toBe('completed');
  });
});

describe('mission kind content', () => {
  const lvl = (missions: unknown[]) => ({
    format: 'metro-rush/level',
    version: 1,
    id: 'test-town',
    name: 'Test Town',
    theme: 'metro-1999',
    bounds: { halfExtent: 120 },
    roads: { grid: { avenuesX: [-60, 0, 60], streetsZ: [-60, 0, 60] } },
    entities: [
      { kind: 'marker', id: 'spawn', at: [-60, 0, 0], yawRad: 1.57 },
      { kind: 'marker', id: 'cp', at: [60, 0, 0] },
    ],
    missions,
    population: {},
  });
  const errors = (missions: unknown[]) => {
    const r = parseContent(lvl(missions), 'level.json', ContentFormat.Level);
    return r.ok ? [] : r.errors;
  };

  test('each new kind checks what it needs', () => {
    expect(errors([{ id: 's', title: 'S', kind: 'stunt', start: 'spawn', checkpoints: [] }]).join()).toContain('targetScore');
    expect(errors([{ id: 'd', title: 'D', kind: 'delivery', start: 'spawn', checkpoints: [] }]).length).toBeGreaterThan(0);
    expect(errors([{ id: 't', title: 'T', kind: 'tail', start: 'spawn', checkpoints: ['cp'] }]).length).toBeGreaterThan(0);
    expect(
      errors([{ id: 't', title: 'T', kind: 'tail', start: 'spawn', checkpoints: ['cp'], tail: { prefab: 'x', start: 'nowhere' } }]).join(),
    ).toContain('nowhere');
    expect(
      errors([
        { id: 'e', title: 'E', kind: 'escape', start: 'spawn', checkpoints: [], copCount: 2 },
        { id: 't', title: 'T', kind: 'tail', start: 'spawn', checkpoints: ['cp'], tail: { prefab: 'x', start: 'cp' } },
        { id: 's', title: 'S', kind: 'stunt', start: 'spawn', checkpoints: [], targetScore: 500 },
      ]),
    ).toEqual([]);
  });

  test('Midtown has one mission of each new kind', () => {
    const kinds = missionsFromLevel(getLevel('midtown')).map((m) => m.kind);
    for (const k of ['delivery', 'escape', 'stunt', 'tail'] as const) expect(kinds).toContain(k);
  });
});

describe('mission kinds in the simulation', () => {
  const sim = () => new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  const drive = (s: Simulation, seconds: number, throttle = 1) => {
    s.setPlayerInput({ throttle, brake: 0, steer: 0, handbrake: false });
    for (let i = 0; i < Math.round(seconds / DT); i++) s.step(DT);
  };

  test('an escape parks its cops behind the start, then sends them all after the player', () => {
    const s = sim();
    s.startMission('escape-market-heat');
    const cops = s.ecs.query(PoliceBrainComponent);
    const chasing = () => cops.filter((id) => s.ecs.requireComponent(id, PoliceBrainComponent).chasing).length;
    drive(s, 1, 0);
    expect(chasing()).toBe(0);
    drive(s, 0.5);
    expect(chasing()).toBe(3);
    // Another mission calls the chase off.
    s.startMission('cruise-free-roam');
    expect(chasing()).toBe(0);
    expect(s.police.escape).toBeNull();
  });

  test('the interceptor is no shield in an escape', () => {
    const s = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'interceptor_gt' });
    s.startMission('escape-market-heat');
    drive(s, 1);
    expect(s.anyPoliceChasing).toBe(true);
  });

  test('the tailed car waits on its start, then drives toward its first stop', () => {
    const s = sim();
    s.startMission('tail-courier');
    const [id] = s.ecs.query(TailTargetComponent);
    const body = s.ecs.requireComponent(id, KinematicBodyComponent).body;
    const mission = s.missions.getCurrentMission();
    const stop = mission.checkpoints[0];
    expect(s.ecs.requireComponent(id, ActiveComponent).active).toBe(true);
    const before = Math.hypot(stop.x - body.position.x, stop.z - body.position.z);
    drive(s, 1, 0);
    expect(Math.hypot(body.position.x - mission.tail!.start.x, body.position.z - mission.tail!.start.z)).toBeLessThan(1);
    drive(s, 6, 0.3);
    expect(Math.hypot(stop.x - body.position.x, stop.z - body.position.z)).toBeLessThan(before - 20);
    // Off the tail mission, the car is put away.
    s.startMission('cruise-free-roam');
    drive(s, DT);
    expect(s.ecs.requireComponent(id, ActiveComponent).active).toBe(false);
  });

  test('the Park Square ramp launches the car into a scored jump', () => {
    const s = sim();
    s.startMission('stunt-park-square');
    let air = 0;
    let longest = 0;
    s.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
    for (let i = 0; i < 60 * 6; i++) {
      s.step(DT);
      air = s.vehicle.groundedCount === 0 ? air + DT : 0;
      longest = Math.max(longest, air);
    }
    expect(longest).toBeGreaterThan(0.85);
    expect(s.missions.getHudState(s.vehicle.position, FWD).objective?.value).not.toStartWith('0 ');
  });
});
