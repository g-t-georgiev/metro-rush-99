import { describe, expect, test } from 'bun:test';
import { ActiveComponent, PedestrianBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { REPLAY_RULES } from '@metro/sim/game/content/replayRules';
import { RaceReplayPlayer } from '@metro/sim/sim/raceReplay';
import { Simulation } from '@metro/sim/sim/Simulation';
import { ReplayPeople } from '../src/game/replayPeople';
import { packReplay, type Replay, unpackReplay } from '../src/game/replays/replayFile';

const { people: RULES } = REPLAY_RULES;
const DT = 1 / 60;
const INFO: Replay['info'] = {
  title: 'Midtown',
  levelId: 'midtown',
  levelVersion: '0123456789abcdef',
  drivenAt: 0,
  timeOfDay: 'noon',
  weather: 'clear',
  look: { paintHex: null, hasStripes: false, rimFinish: 'alloy', rimSpokes: 5, kits: { frontBumper: 'stock', rearBumper: 'stock', spoiler: 'stock', hood: 'stock' } },
};

interface Then {
  sec: number;
  people: { x: number; z: number; leap: number; awayM: number }[];
}

/** Half a minute of driving with where everybody was twice a second, and its recording. */
function drive() {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.leaveEvent();
  const ids = [...sim.ecs.query(PedestrianBrainComponent)];
  const peds = ids.map((id) => sim.ecs.requireComponent(id, PedestrianBrainComponent));
  const start = sim.elapsedTime;
  const then: Then[] = [];
  for (let i = 1; i <= 60 * 30; i++) {
    sim.setPlayerInput({ throttle: 0.6, brake: 0, steer: Math.sin(i / 90) * 0.3, handbrake: false });
    // Somebody near leaps out of the way.
    if (i === 600) {
      const { x, z } = sim.vehicle.position;
      const near = peds.reduce((a, b) => (Math.hypot(a.position.x - x, a.position.z - z) < Math.hypot(b.position.x - x, b.position.z - z) ? a : b));
      near.diveTimer = near.diveDuration;
      Object.assign(near.diveVel, { x: 4, y: 0, z: 0 });
    }
    sim.step(DT);
    if (i % 30 !== 0) continue;
    const { x, z } = sim.vehicle.position;
    then.push({ sec: sim.elapsedTime - start, people: peds.map((p) => ({ x: p.position.x, z: p.position.z, leap: p.diveTimer, awayM: Math.hypot(p.position.x - x, p.position.z - z) })) });
  }
  return { sim, ids, peds, then, recording: sim.raceReplay.buildRecording() };
}

const drove = drive();

describe('the people in a replay', () => {
  test('are where they were, whoever was near', async () => {
    const { recording, then } = drove;
    const opened = await unpackReplay(await packReplay({ info: INFO, recording }));
    const player = new RaceReplayPlayer(opened.recording);
    const pose = { x: 0, y: 0, z: 0, headingRad: 0, leap: 0 };
    let shown = 0;
    let leaping = 0;
    for (const { sec, people } of then) {
      // In the very last moment they stand where they were noted last.
      if (sec > recording.durationSec - RULES.everySec * 2) continue;
      player.seek(sec);
      let atOnce = 0;
      people.forEach((was, i) => {
        const here = player.person(i, pose);
        if (here) atOnce++;
        if (was.awayM > RULES.withinM + 40) return expect(here).toBe(false);
        if (was.awayM > RULES.withinM - 15 || !here) return;
        shown++;
        if (pose.leap > 0) leaping++;
        // A leap is quick: there they may be off by what one goes in a fifth of a second.
        expect(Math.hypot(pose.x - was.x, pose.z - was.z)).toBeLessThan(was.leap > 0 || pose.leap !== 0 ? 1.5 : 0.6);
      });
      expect(atOnce).toBeLessThanOrEqual(RULES.atOnce);
    }
    expect(shown).toBeGreaterThan(500);
    expect(leaping).toBeGreaterThan(0);
  });

  test('take little room', () => {
    const { recording } = drove;
    const notes = [...recording.people!.values()].reduce((sum, keys) => sum + keys.length, 0);
    const people = recording.people!.size;
    // One noted five times a second would be 150 notes each.
    expect(notes / people).toBeLessThan(25);
  });

  test('stand in for those of the city, who are back as they were after it', () => {
    const { sim, ids, peds, recording } = drove;
    const state = () => peds.map((p, i) => [p.position.x, p.position.y, p.position.z, p.prevPosition.x, p.headingRad, p.diveTimer, p.hopTimer, sim.ecs.requireComponent(ids[i], ActiveComponent).active]);
    const was = state();
    const show = new ReplayPeople();
    const player = new RaceReplayPlayer(recording);
    show.begin(sim.ecs);
    player.seek(5);
    show.show(sim.ecs, player);
    const out = ids.filter((id) => sim.ecs.requireComponent(id, ActiveComponent).active).length;
    expect(out).toBeGreaterThan(5);
    expect(out).toBeLessThanOrEqual(RULES.atOnce);
    show.end(sim.ecs);
    expect(state()).toEqual(was);
  });

  // Last but one of those that use the drive: it cuts the recording.
  test('are right in what is kept of a long drive, too', () => {
    const { sim, then, recording } = drove;
    (sim.raceReplay as unknown as { dropBefore(sec: number): void }).dropBefore(12);
    const kept = sim.raceReplay.buildRecording();
    const goneSec = recording.durationSec - kept.durationSec;
    expect(goneSec).toBeGreaterThan(5);
    const player = new RaceReplayPlayer(kept);
    const pose = { x: 0, y: 0, z: 0, headingRad: 0, leap: 0 };
    let shown = 0;
    for (const { sec, people } of then) {
      if (sec < goneSec + 0.5 || sec > recording.durationSec - RULES.everySec * 2) continue;
      player.seek(sec - goneSec);
      people.forEach((was, i) => {
        if (was.leap > 0 || !player.person(i, pose) || pose.leap !== 0) return;
        shown++;
        expect(Math.hypot(pose.x - was.x, pose.z - was.z)).toBeLessThan(1);
      });
    }
    expect(shown).toBeGreaterThan(200);
  });

  test('are missing from an older file, which opens as before', async () => {
    const { sim, ids, recording } = drove;
    const { people: _none, ...old } = recording;
    const opened = await unpackReplay(await packReplay({ info: INFO, recording: old }));
    expect(opened.recording.people).toBeUndefined();
    const show = new ReplayPeople();
    show.begin(sim.ecs);
    show.show(sim.ecs, new RaceReplayPlayer(opened.recording));
    expect(ids.some((id) => sim.ecs.requireComponent(id, ActiveComponent).active)).toBe(false);
    show.end(sim.ecs);
  });
});
