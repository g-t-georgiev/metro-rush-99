import { describe, expect, test } from 'bun:test';
import { racesOnline } from '@metro/shared';
import { KinematicBodyComponent, RivalBrainComponent } from '@metro/sim/ecs/components';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { RACE_CHOICES } from '@metro/sim/game/content/raceChoices';
import { closesStreets } from '@metro/sim/game/mission/blocks';
import { runKey } from '@metro/sim/game/mission/stages';
import { missionsFromLevel, MissionManager } from '@metro/sim/game/missions';
import { type OwnRace, ownRaceId, ownRaceStop, planOwnRace } from '@metro/sim/game/ownRace';
import { raceCourse } from '@metro/sim/game/raceGates';
import { distanceToEdge, edgesNear, nodeY } from '@metro/sim/game/roadNetwork';
import { withSetup } from '@metro/sim/game/raceSetup';
import { isSpotVisibleToPlayer } from '@metro/sim/game/trafficBubble';
import { Simulation } from '@metro/sim/sim/Simulation';
import { legsDriven } from '@metro/sim/sim/raceLine';
import { OWN_RACES_STORAGE_KEY, OwnRaces } from '../src/game/services/OwnRaces';
import { addStop, faultWords, moveStop, newDraft, removeStop, stopAt, stopName } from '../src/ui/menu/raceDraft';
import { worldToMap } from '../src/ui/menu/mapView';

const RULES = RACE_CHOICES.own;
const level = getLevel('midtown');
const { roadGraph: graph } = bakeLevel(level, GAME_CONTENT);

const LOOP: OwnRace = { title: 'Round the block', stops: [{ x: -216, z: -391 }, { x: 331, z: -477 }, { x: 430, z: 369 }, { x: -409, z: 474 }], loop: true, laps: 2 };
const SPRINT: OwnRace = { ...LOOP, loop: false };

const memory = (): { getItem(k: string): string | null; setItem(k: string, v: string): void; all: Map<string, string> } => {
  const all = new Map<string, string>();
  return { all, getItem: (k) => all.get(k) ?? null, setItem: (k, v) => void all.set(k, v) };
};

describe('a race drawn on the map', () => {
  test('is an open race along the roads, from a grid on the ground to the last corner', () => {
    const { mission, fault, way, lengthM } = planOwnRace(SPRINT, graph);
    expect(fault).toBeNull();
    expect([mission!.kind, mission!.laps, mission!.timeLimitSec, mission!.checkpoints.length, closesStreets(mission!)]).toEqual(['checkpoint', 1, 0, 3, false]);
    expect(mission!.checkpoints.at(-1)!.label).toBe('Finish');
    expect(lengthM).toBeGreaterThan(2500);
    // Every piece of the way is a road.
    for (let i = 1; i < way.length; i++) {
      const [x, z] = [(way[i - 1].x + way[i].x) / 2, (way[i - 1].z + way[i].z) / 2];
      expect(Math.min(...edgesNear(graph.nodes, graph.edges!, x, z).map((e) => distanceToEdge(graph.nodes, e, x, z)))).toBeLessThan(1);
    }
    // And the race goes along that very way.
    const driven = raceCourse(mission!, graph).legs.flatMap((l) => l.points);
    for (const p of driven.slice(1)) expect(way.some((w) => Math.hypot(w.x - p.x, w.z - p.z) < 0.01)).toBe(true);
  });

  test('a loop ends where it began, and its line is laid lap after lap', () => {
    const { mission } = planOwnRace(LOOP, graph);
    expect([mission!.laps, mission!.checkpoints.length]).toEqual([2, 4]);
    expect(Math.hypot(mission!.checkpoints[3].x - LOOP.stops[0].x, mission!.checkpoints[3].z - LOOP.stops[0].z)).toBeLessThan(2);
    const course = raceCourse(mission!, graph);
    expect(legsDriven(course)).toHaveLength(8);
    // Other laps for one run, as the setup panel offers them.
    expect(legsDriven(raceCourse(withSetup(mission!, { laps: 5 }), graph))).toHaveLength(20);
    expect(legsDriven(raceCourse(withSetup(mission!, { laps: 1 }), graph))).toHaveLength(4);
    const lines = [LOOP, { ...LOOP, laps: 1 }, SPRINT].map((r) => planOwnRace(r, graph).lengthM);
    expect(lines[0]).toBeGreaterThan(lines[1] * 1.9);
    expect(lines[1]).toBeGreaterThan(lines[2]);
  });

  test('stops only at junctions on the ground, near the tap', () => {
    const rnd = (i: number) => ((i * 7919) % 3400) - 1700;
    for (let i = 1; i < 120; i++) {
      const at = { x: rnd(i), z: rnd(i * 3) };
      const stop = ownRaceStop(graph, at);
      if (!stop) continue;
      expect(Math.hypot(stop.x - at.x, stop.z - at.z)).toBeLessThan(RULES.snapM + 1);
      const node = graph.nodes.find((n) => Math.hypot(n.x - stop.x, n.z - stop.z) < 1 && n.neighbors.length > 2);
      expect(nodeY(node!)).toBeLessThan(0.3);
    }
    expect(ownRaceStop(graph, { x: 5000, z: 5000 })).toBeNull();
  });

  test('says what is wrong with one that cannot be driven', () => {
    const why = (stops: OwnRace['stops'], loop = false, laps = 1) => planOwnRace({ title: '', stops, loop, laps }, graph).fault;
    const [a, b] = LOOP.stops;
    expect(why([])).toEqual({ why: 'too-few' });
    expect(why([a])).toEqual({ why: 'too-few' });
    expect(why([a, { x: 5000, z: 0 }])).toEqual({ why: 'no-junction', stop: 1 });
    expect(why([a, b, b])).toEqual({ why: 'too-near', stop: 2 });
    expect(why(LOOP.stops, true, 20)).toEqual({ why: 'too-long' });
    // Streets that nothing joins.
    const node = (id: number, x: number, z: number, neighbors: number[]) => ({ id, x, z, neighbors });
    const star = (id: number, x: number) => [node(id, x, 0, [id + 1, id + 2, id + 3]), node(id + 1, x + 50, 0, [id]), node(id + 2, x, 50, [id]), node(id + 3, x, -50, [id])];
    expect(planOwnRace({ title: '', stops: [{ x: 0, z: 0 }, { x: 400, z: 0 }], loop: false, laps: 1 }, { nodes: [...star(0, 0), ...star(4, 400)], edges: [] }).fault).toEqual({ why: 'no-way', stop: 1 });
    for (const fault of [{ why: 'too-few' }, { why: 'no-junction', stop: 1 }, { why: 'too-near', stop: 0 }, { why: 'no-way', stop: 3 }, { why: 'too-long' }, { why: 'no-grid' }] as const) expect(faultWords(fault, LOOP).length).toBeGreaterThan(10);
  });

  test('is nobody else\'s: not online, not next in line, with a best time of its own', () => {
    const { mission } = planOwnRace(LOOP, graph);
    const m = new MissionManager(missionsFromLevel(level), graph);
    const listed = m.list().map((e) => e.id);
    m.ownRace = (id) => (id === mission!.id ? mission! : null);
    expect(racesOnline(mission!)).toBe(false);
    m.startMissionById(listed[1], 0);
    m.startMissionById(mission!.id, 0);
    expect([m.getCurrentMission().id, m.getHudState(mission!.spawn, { x: 0, y: 0, z: -1 }).own]).toEqual([mission!.id, true]);
    expect(m.list().map((e) => e.id)).toEqual(listed);
    // A rewind and a retry keep it, also once it has been deleted.
    const snapshot = m.snapshot();
    m.ownRace = () => null;
    m.restore(snapshot);
    expect(m.getCurrentMission()).toBe(mission!);
    expect(m.retry(0)).toBe(mission!);
    expect(m.cycleMission(0).id).toBe(listed[2]);
    expect(new Set([runKey(mission!), runKey(planOwnRace(SPRINT, graph).mission!), runKey(planOwnRace({ ...LOOP, laps: 3 }, graph).mission!), ...listed]).size).toBe(listed.length + 3);
  });
});

describe('the races kept on this device', () => {
  test('come back as they were, by city, and junk is left out', () => {
    const store = memory();
    const races = new OwnRaces('midtown', graph, store);
    const { id, kept } = races.save({ ...LOOP, id: null });
    expect([id, kept]).toEqual([ownRaceId(LOOP), true]);
    new OwnRaces('chicago', graph, store).save({ ...SPRINT, id: null });
    const again = new OwnRaces('midtown', graph, store);
    expect(again.list()).toEqual([{ ...LOOP, id }]);
    expect(again.mission(id)!.title).toBe(LOOP.title);
    expect(again.mission(id)).toBe(again.mission(id));
    again.remove(id);
    expect(new OwnRaces('midtown', graph, store).list()).toEqual([]);
    expect(new OwnRaces('chicago', graph, store).list()).toHaveLength(1);
    store.setItem(OWN_RACES_STORAGE_KEY, JSON.stringify({ midtown: [null, { title: 1 }, { ...LOOP, laps: 0 }, { ...LOOP, stops: [{ x: 'a' }] }, LOOP] }));
    expect(new OwnRaces('midtown', graph, store).list()).toHaveLength(1);
    store.setItem(OWN_RACES_STORAGE_KEY, 'no json');
    expect(new OwnRaces('midtown', graph, store).list()).toEqual([]);
  });

  test('a changed race takes the place of the old one, and the same route is there once', () => {
    const races = new OwnRaces('midtown', graph, memory());
    const a = races.save({ ...LOOP, id: null }).id;
    const b = races.save({ ...SPRINT, title: 'B', id: null }).id;
    const c = races.save({ ...LOOP, title: 'Longer', laps: 5, id: a }).id;
    expect(races.list().map((r) => [r.id, r.title])).toEqual([[c, 'Longer'], [b, 'B']]);
    expect(races.mission(a)).toBeNull();
    races.save({ ...SPRINT, title: 'Again', id: c });
    expect(races.list().map((r) => [r.id, r.title])).toEqual([[b, 'Again']]);
  });

  test('without storage they last the session', () => {
    const races = new OwnRaces('midtown', graph, null);
    expect(races.save({ ...LOOP, id: null }).kept).toBe(false);
    expect(races.list()).toHaveLength(1);
  });
});

describe('drawing it', () => {
  const view = { panX: 0, panZ: 0, zoom: 1, halfExtent: 1800 };

  test('taps add corners up to the most there can be, drags move them, and a loop needs two', () => {
    let draft = newDraft();
    for (const at of LOOP.stops) draft = addStop(draft, graph, { x: at.x + 5, z: at.z - 4 })!;
    expect(draft.stops).toEqual([...LOOP.stops]);
    expect(addStop(draft, graph, { x: 9000, z: 0 })).toBeNull();
    expect(moveStop(draft, graph, 1, LOOP.stops[1])).toBe(draft);
    expect(moveStop(draft, graph, 1, { x: 9000, z: 0 })).toBe(draft);
    expect(moveStop(draft, graph, 1, { x: 768, z: 652 }).stops[1]).toEqual({ x: 768, z: 652 });
    expect([0, 1, 3].map((i) => stopName(draft, i))).toEqual(['the start', 'checkpoint 1', 'the finish']);
    let loop = { ...draft, loop: true };
    for (let i = 0; i < 2; i++) loop = removeStop(loop, 0);
    expect(loop.loop).toBe(true);
    expect(removeStop(loop, 0).loop).toBe(false);
    const full = { ...draft, stops: Array.from({ length: RULES.stops }, () => LOOP.stops[0]) };
    expect(addStop(full, graph, LOOP.stops[1])).toBeNull();
  });

  test('a finger takes hold of the nearest stop within reach', () => {
    const p = worldToMap(view, LOOP.stops[2].x, LOOP.stops[2].z);
    const at = (px: number) => ({ x: p.x / 560 + px / 320, y: p.y / 560 });
    expect(stopAt(view, 320, LOOP.stops, at(0), 20)).toBe(2);
    expect(stopAt(view, 320, LOOP.stops, at(18), 20)).toBe(2);
    expect(stopAt(view, 320, LOOP.stops, at(25), 20)).toBe(-1);
  });
});

describe('the rivals in it', () => {
  /**
   * Two laps that turn back at a corner and up a ramp; the player stands at the start or far away. One rival is held
   * fast soon after the start until it is put back: `seen` says whether that is in the player's view. How often one was
   * put back, and from how far away.
   */
  function drive(far: boolean, seconds: number) {
    const sim = new Simulation({ level: getLevel('chicago'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const { mission } = planOwnRace({ title: 't', stops: [{ x: -925, z: -1117 }, { x: -1063, z: -913 }], loop: true, laps: 2 }, sim.city.roadGraph);
    sim.missions.ownRace = (id) => (id === mission!.id ? mission! : null);
    sim.startMission(mission!.id);
    const ids = sim.ecs.query(RivalBrainComponent, KinematicBodyComponent).filter((id) => sim.ecs.requireComponent(id, RivalBrainComponent).racesIn(undefined));
    const brains = ids.map((id) => sim.ecs.requireComponent(id, RivalBrainComponent));
    const at = () => ids.map((id) => ({ ...sim.ecs.requireComponent(id, KinematicBodyComponent).body.position }));
    const jumps: number[] = [];
    let seen = false;
    const held = sim.ecs.requireComponent(ids[0], KinematicBodyComponent).body;
    let hold: { x: number; y: number; z: number } | null = null;
    let last = at();
    for (let i = 0; i < 60 * seconds && !brains.every((r) => r.finished); i++) {
      if (far && i === 60) Object.assign(sim.vehicle.position, { x: 900, z: 700 });
      sim.setPlayerInput({ throttle: i < 40 ? 0.3 : 0, brake: 0, steer: 0, handbrake: i >= 40 });
      sim.step(1 / 60);
      if (i === (far ? 240 : 90)) {
        hold = { ...held.position };
        seen = isSpotVisibleToPlayer(sim.city, null, sim.vehicle.position.x, sim.vehicle.position.z, hold.x, hold.z, []);
      }
      const putBack = sim.rivals.recovery.count;
      if (putBack > jumps.length) {
        jumps.push(Math.hypot(last[0].x - sim.vehicle.position.x, last[0].z - sim.vehicle.position.z));
        hold = null;
      }
      if (hold) {
        Object.assign(held.position, hold);
        Object.assign(held.velocity, { x: 0, y: 0, z: 0 });
      }
      last = at();
    }
    return { brains, jumps, seen };
  }

  test('one that got stuck is put back on the line unseen, and all drive every lap', () => {
    const { brains, jumps, seen } = drive(true, 240);
    expect(seen).toBe(false);
    expect(brains.map((r) => [r.lap, r.finished])).toEqual(brains.map(() => [2, true]));
    expect(brains.length).toBeGreaterThan(1);
    expect(jumps.length).toBeGreaterThan(0);
  }, 60_000);

  test('but never while the player could see it', () => {
    const { jumps, seen } = drive(false, 60);
    expect(seen).toBe(true);
    expect(jumps).toEqual([]);
  }, 30_000);
});
