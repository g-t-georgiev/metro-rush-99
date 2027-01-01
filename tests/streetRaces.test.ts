import { describe, expect, test } from 'bun:test';
import type { EntityId } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, RoamerBrainComponent } from '@metro/sim/ecs/components';
import { streetPace } from '@metro/sim/ecs/streetPilot';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { POLICE_TUNING } from '@metro/sim/game/content/policeTuning';
import { RACER_TUNING } from '@metro/sim/game/content/racerTuning';
import { MIN_ACTIVE_ROAMERS } from '@metro/sim/ecs/roamerSystem';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
const { among: AMONG } = RACER_TUNING;

/** Free roam in Midtown with the player's car standing, and two street racers behind each other on a street near it. */
function meeting(racers = 8) {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.leaveEvent();
  sim.roamers.desiredCount = racers;
  sim.police.enabled = false;
  sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
  sim.step(DT);
  const { nodes } = sim.city.roadGraph;
  const body = (id: EntityId) => sim.ecs.requireComponent(id, KinematicBodyComponent).body;
  const brain = (id: EntityId) => sim.ecs.requireComponent(id, RoamerBrainComponent);
  const pair = sim.ecs.query(RoamerBrainComponent, KinematicBodyComponent).slice(0, 2);
  const low = (id: number) => (nodes[id].y ?? 0) < 0.1;
  const long = (a: number, b: number) => Math.hypot(nodes[a].x - nodes[b].x, nodes[a].z - nodes[b].z);
  const standsAt = (start: { id: number }) => nodes.find((n) => low(n.id) && n.neighbors.length > 0 && long(n.id, start.id) > 85 && long(n.id, start.id) < 110);
  const start = nodes.find((n) => standsAt(n) && low(n.id) && Math.hypot(n.x, n.z) < 700 && n.neighbors.length > 2 && n.neighbors.some((to) => low(to) && long(n.id, to) > 60))!;
  const { x, z } = standsAt(start)!;
  sim.settleAtPose(x, z, 0, undefined, false);
  const to = nodes[start.neighbors.find((n) => low(n) && long(start.id, n) > 60)!];
  const l = Math.hypot(to.x - start.x, to.z - start.z);
  pair.forEach((id, i) => {
    const along = 15 + i * 25;
    Object.assign(body(id).position, { x: start.x + ((to.x - start.x) / l) * along, y: 0.65, z: start.z + ((to.z - start.z) / l) * along });
    body(id).headingRad = Math.atan2(-(to.x - start.x), -(to.z - start.z));
    Object.assign(brain(id), { route: [], destNodeId: -1 });
  });
  const { races } = sim.roamers;
  /** As if the longest time between two races had gone by. */
  const due = () => {
    races.update(sim.ecs, sim.city, sim.vehicle.position, true, AMONG.everySec[1]);
    for (let i = 0; i < 4 && !races.current; i++) races.update(sim.ecs, sim.city, sim.vehicle.position, true, 0);
  };
  return { sim, races, body, brain, due };
}

const active = (sim: Simulation) => sim.ecs.query(RoamerBrainComponent, ActiveComponent).filter((id) => sim.ecs.requireComponent(id, ActiveComponent).active);

describe('street racers among themselves', () => {
  test('close up, race to one place and part, and nobody can challenge them meanwhile', () => {
    const { sim, races, body, brain, due } = meeting();
    due();
    const race = races.current!;
    expect(race.racers.length).toBeGreaterThanOrEqual(2);
    expect(race.racers.length).toBeLessThanOrEqual(3);
    const racers = [...race.racers];
    const goal = sim.city.roadGraph.nodes[race.goalId];
    let raced = false;
    let nearest = Infinity;
    for (let t = 0; t < AMONG.gather.mostSec + AMONG.mostSec + 1 && races.current; t += DT) {
      sim.step(DT);
      raced ||= race.phase === 'race';
      for (const id of racers) nearest = Math.min(nearest, Math.hypot(body(id).position.x - goal.x, body(id).position.z - goal.z));
      const offered = sim.getRoamerChallengeCandidate();
      if (offered) expect(brain(offered.roamerEntity).race).toBeNull();
    }
    expect(raced).toBe(true);
    expect(nearest).toBeLessThan(RACER_TUNING.duel.finishM);
    expect(races.current).toBeNull();
    for (const id of racers) expect(brain(id).race).toBeNull();
  }, 60_000);

  test('one of them right beside the player is no offer until it is over', () => {
    const { sim, races, body, due } = meeting();
    due();
    const [id] = races.current!.racers;
    for (const other of active(sim)) if (other !== id) body(other).position.x += 5000;
    Object.assign(body(id).position, { x: sim.vehicle.position.x + 10, y: sim.vehicle.position.y, z: sim.vehicle.position.z });
    expect(sim.getRoamerChallengeCandidate()).toBeNull();
    expect(sim.triggerNearestRoamerChallenge()).toBe(false);
    races.stop(sim.ecs);
    expect(sim.getRoamerChallengeCandidate()?.roamerEntity).toBe(id);
  }, 20_000);

  test('drive as hard as against the player, on every difficulty', () => {
    const { sim, brain } = meeting();
    const racer = brain(active(sim)[0]);
    const level = { topSpeed: 1, cornering: 1 };
    const alone = streetPace(racer, level);
    racer.race = 'race';
    const racing = streetPace(racer, level);
    racer.race = null;
    racer.challenged = true;
    expect(racing).toEqual(streetPace(racer, level));
    expect(racing).not.toEqual(alone);
  }, 20_000);

  test('leave enough others for the player', () => {
    const { sim, races, due } = meeting(MIN_ACTIVE_ROAMERS);
    expect(active(sim)).toHaveLength(MIN_ACTIVE_ROAMERS);
    for (let i = 0; i < 6; i++) {
      due();
      // Even with as few as a slow device has, two can race.
      expect(races.current!.racers.length).toBe(2);
      expect(active(sim).length - races.current!.racers.length).toBeGreaterThanOrEqual(AMONG.leaveFree);
      races.stop(sim.ecs);
    }
  }, 20_000);

  for (const [what, end] of [
    ['an event', (sim: Simulation) => void sim.startMission(getLevel('midtown').missions.find((m) => m.kind === 'circuit')!.id)],
    ['other players', (sim: Simulation) => void (sim.roamers.mayRaceEachOther = false)],
    ['a time trial', (sim: Simulation) => {
      sim.roamers.enabled = false;
      sim.roamers.sendAway(sim.ecs);
      expect(active(sim)).toEqual([]);
    }],
    ['the player\'s own race', (sim: Simulation) => {
      const free = active(sim).find((id) => !sim.ecs.requireComponent(id, RoamerBrainComponent).race)!;
      Object.assign(sim.ecs.requireComponent(free, KinematicBodyComponent).body.position, { x: sim.vehicle.position.x + 8, y: sim.vehicle.position.y, z: sim.vehicle.position.z });
      expect(sim.triggerNearestRoamerChallenge()).toBe(true);
    }],
    ['a rewind', (sim: Simulation) => {
      expect(sim.beginRewind()).toBe(true);
      for (let i = 0; i < 30; i++) sim.stepRewind(DT);
      sim.resumeRewind();
    }],
  ] as const) {
    test(`stop at once for ${what}`, () => {
      const { sim, races, brain, due } = meeting();
      due();
      const racers = [...races.current!.racers];
      for (let i = 0; i < 120; i++) sim.step(DT);
      expect(races.current).not.toBeNull();
      end(sim);
      sim.step(DT);
      expect(races.current).toBeNull();
      for (const id of racers) expect(brain(id).race).toBeNull();
    }, 20_000);
  }
});

describe('the police after an event', () => {
  test('let the player roll out from the finish, but only for a while', () => {
    const { sim, body } = meeting();
    sim.police.enabled = true;
    sim.traffic.enabled = sim.roamers.enabled = false;
    sim.startMission(getLevel('midtown').missions.find((m) => m.kind === 'checkpoint')!.id);
    for (let i = 0; i < 600 && sim.missions.state !== 'active'; i++) sim.step(DT);
    const cop = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent)[0];
    const { x, y, z } = sim.vehicle.position;
    /** Fast past a cop for one step. */
    const pass = () => {
      sim.settleAtPose(x, z, 0, undefined, false);
      Object.assign(sim.vehicle.velocity, { x: 0, y: 0, z: -45 });
      Object.assign(body(cop).position, { x: x + 12, y, z });
      Object.assign(sim.ecs.requireComponent(cop, PoliceBrainComponent), { lookSec: 0 });
      sim.step(DT);
      return sim.anyPoliceChasing;
    };
    sim.missions.restore({ ...sim.missions.snapshot(), status: 'completed' });
    expect(sim.missions.eventRunning).toBe(false);
    expect(pass()).toBe(false);
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    sim.settleAtPose(x, z, 0, undefined, false);
    for (let t = 0; t < POLICE_TUNING.notice.afterEventSec; t += DT) sim.step(DT);
    expect(pass()).toBe(true);
  }, 30_000);
});
