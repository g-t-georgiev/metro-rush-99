import { describe, expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { ActiveComponent, KinematicBodyComponent, PedestrianBrainComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { bakeLevel, type CityRoadNode } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import { junctionRoads } from '@metro/sim/game/junctions';
import type { RoadDemand } from '@metro/sim/game/signalDemand';
import { conflictsOf, crossingGroups, longestRed, type WayIn, waysIn, withGreenNow } from '@metro/sim/game/signalPlans';
import { roadToClear, roadToServe } from '@metro/sim/game/signalReact';
import { junctionInFront } from '@metro/sim/game/stopAtLight';
import { approachKey, plannedLight, SIGNAL_AMBER_SEC, type SignalLight, type SignalPlan } from '@metro/sim/game/trafficRules';
import { Simulation } from '@metro/sim/sim/Simulation';
import { CHASING, ON_PATROL } from './policeJobs';

const { plan: RULES, react: REACT, onCall: ON_CALL } = STREET_RULES.signals;
const DT = 1 / 60;
type Crossing = { nodes: CityRoadNode[]; ways: WayIn[]; plan: SignalPlan; conflicts: (number | null)[][] };

function crossingsOf({ nodes, edges }: ReturnType<typeof bakeLevel>['roadGraph']): Crossing[] {
  const roads = junctionRoads(nodes, edges!);
  return crossingGroups(nodes, roads)
    .map((group) => ({ nodes: group.map((id) => nodes[id]), ways: waysIn(group, roads) }))
    .filter((c) => c.ways.length > 0)
    .map((c) => ({ ...c, plan: c.nodes[0].signals!, conflicts: conflictsOf(c.ways, roads) }));
}

/** Watches the lights of a crossing from outside, as the conflict monitor in a real cabinet does. */
class Monitor {
  private readonly last: { light: SignalLight; since: number }[];
  /** The greens that have ended, in order: by which way, and how long. */
  public readonly greens: { way: number; sec: number }[] = [];
  public longestRedSec = 0;
  private begun = false;
  constructor(private readonly c: Crossing, private readonly stepSec: number) {
    this.last = c.ways.map(() => ({ light: 'red', since: -Infinity }));
  }

  public look(t: number): void {
    const { ways, plan, conflicts, nodes } = this.c;
    // Crossings that work as one keep one plan between them.
    for (const n of nodes) if (n.signals !== plan) throw new Error('a crossing left its group');
    const slack = this.stepSec * 1.5;
    const lights = ways.map((w) => plannedLight(plan, w.key, t));
    // Since when they show what the first look finds, nobody knows.
    if (!this.begun) lights.forEach((light, i) => (this.last[i].light = light));
    this.begun = true;
    lights.forEach((light, i) => {
      const was = this.last[i];
      if (light === was.light) return;
      const change = `${was.light} ${light}`;
      if (!['red green', 'green amber', 'amber red'].includes(change)) throw new Error(`${change} at ${t}`);
      if (was.since > -Infinity) {
        if (light === 'red' && Math.abs(t - was.since - SIGNAL_AMBER_SEC) > slack) throw new Error(`amber for ${t - was.since} s`);
        if (light === 'amber') this.greens.push({ way: i, sec: t - was.since });
        if (light === 'green') this.longestRedSec = Math.max(this.longestRedSec, t - was.since);
      }
      if (light === 'green') {
        ways.forEach((_, j) => {
          if (conflicts[j][i] === null) return;
          if (lights[j] !== 'red') throw new Error(`two ways that cross are open at ${t}`);
          if (this.last[j].light === 'red' && t - this.last[j].since < conflicts[j][i]! - slack) throw new Error(`red for only ${t - this.last[j].since} s in between`);
        });
      }
      this.last[i] = { light, since: t };
    });
    lights.forEach((a, i) => a !== 'red' && lights.forEach((b, j) => {
      if (b !== 'red' && conflicts[i][j] !== null) throw new Error(`two ways that cross are open at ${t}`);
    }));
  }
}

const nobody = (): boolean => false;
const waiting = (waitSec = 60): RoadDemand => ({ nextSec: 0, waitSec, callSec: Infinity });

describe.each(['midtown', 'chicago', 'midtown-classic'])('lights that react in %s', (cityId) => {
  const crossings = crossingsOf(bakeLevel(getLevel(cityId), GAME_CONTENT).roadGraph);

  test('whoever comes and whoever calls: never two that cross, always amber and the red pause', () => {
    const random = createRng(7);
    let served = 0;
    let cleared = 0;
    for (const c of crossings) {
      const monitor = new Monitor(c, 0.25);
      const demand = new Map<number, RoadDemand>();
      const start = random() * 1000;
      for (let k = 0; k < 1200; k++) {
        const t = start + k * 0.25;
        if (k % 6 === 0) {
          demand.clear();
          for (const w of c.ways) if (random() < 0.35) demand.set(w.key, { nextSec: random() * 12, waitSec: random() < 0.6 ? random() * 20 : 0, callSec: random() < 0.04 ? random() * 8 : Infinity });
        }
        const urgent = roadToClear(c.plan, demand, t, nobody);
        const key = urgent ?? roadToServe(c.plan, demand, t, nobody);
        if (key !== null) {
          const { call } = withGreenNow(c.plan, key, t);
          c.plan.call = { ...call!, urgent: urgent !== null };
          delete c.plan.call.before?.before;
          if (urgent === null) served++;
          else cleared++;
        }
        monitor.look(t);
      }
      delete c.plan.call;
    }
    expect(served).toBeGreaterThan(crossings.length);
    expect(cleared).toBeGreaterThan(crossings.length);
  });

  test('for cars that wait nobody gets a green that is too short, and nobody waits too long', () => {
    const random = createRng(11);
    for (const c of crossings) {
      const monitor = new Monitor(c, 0.25);
      for (let k = 0; k < 1200; k++) {
        const t = 500 + k * 0.25;
        const demand = new Map(c.ways.filter(() => random() < 0.3).map((w) => [w.key, waiting()] as const));
        const key = roadToServe(c.plan, demand, t, nobody);
        if (key !== null) c.plan.call = withGreenNow({ ...c.plan, call: undefined, ...(c.plan.call && { call: { ...c.plan.call, before: undefined } }) }, key, t).call;
        monitor.look(t);
      }
      delete c.plan.call;
      expect(Math.min(...monitor.greens.slice(c.ways.length).map((g) => g.sec))).toBeGreaterThan(RULES.minGreenSec - 0.4);
      const most = Math.max(RULES.maxRedSec, ...c.ways.map((w) => longestRed(c.plan, [w.key])));
      expect(monitor.longestRedSec).toBeLessThan(most + 0.6);
    }
  });
});

describe('one crossing', () => {
  const level = getLevel('midtown-classic');
  const all = (own?: typeof level.signals): Crossing[] => crossingsOf(bakeLevel({ ...level, signals: own }, GAME_CONTENT).roadGraph);
  const c = all().find((x) => x.ways.length === 4 && x.plan.clearSec.length === 2 && x.nodes.length === 1)!;
  const [first, other] = [0, 1].map((phase) => c.ways.filter((w) => c.plan.phaseOf[w.key] === phase));
  /** The first phase has had green for so long then. */
  const at = (sec: number): number => c.plan.cycleSec * 4 - c.plan.offsetSec + c.plan.slots[0].at + sec;
  const greenIn = (plan: SignalPlan, key: number, t: number): number => {
    for (let s = 0; s < 60; s += 0.05) if (plannedLight(plan, key, t + s) === 'green') return s;
    return Infinity;
  };

  test('a car that waits gets green sooner once nobody comes the other way', () => {
    const { key } = other[0];
    const t = at(RULES.minGreenSec);
    expect(roadToServe(c.plan, new Map([[key, waiting()]]), t, nobody)).toBe(key);
    expect(greenIn(withGreenNow(c.plan, key, t), key, t)).toBeLessThan(greenIn(c.plan, key, t) - REACT.gainSec + 0.1);
    // The others have only just got theirs; somebody comes there; it does not wait yet; it is no gain.
    expect(roadToServe(c.plan, new Map([[key, waiting()]]), at(RULES.minGreenSec - 0.5), nobody)).toBeNull();
    expect(roadToServe(c.plan, new Map([[key, waiting()], [first[0].key, { nextSec: REACT.gapSec - 0.1, waitSec: 0, callSec: Infinity }]]), t, nobody)).toBeNull();
    expect(roadToServe(c.plan, new Map([[key, waiting(REACT.waitSec / 2)]]), t, nobody)).toBeNull();
    expect(roadToServe(c.plan, new Map([[key, waiting()]]), at(c.plan.slots[0].greenSec - 0.5), nobody)).toBeNull();
  });

  test('people on foot get across first', () => {
    const { key } = other[0];
    const walks = (phase: number): boolean => phase === c.plan.phaseOf[key];
    const demand = new Map([[key, { ...waiting(), callSec: 1 }]]);
    expect(roadToServe(c.plan, demand, at(RULES.minGreenSec), walks)).toBeNull();
    expect(roadToClear(c.plan, demand, at(RULES.minGreenSec), walks)).toBeNull();
  });

  test('somebody on a call gets green, and keeps it for a while against another', () => {
    const [a, b] = [other[0].key, first[0].key];
    const coming = (callSec: number): RoadDemand => ({ nextSec: Infinity, waitSec: 0, callSec });
    const t = at(ON_CALL.leastGreenSec);
    expect(roadToClear(c.plan, new Map([[a, coming(ON_CALL.aheadSec + 1)]]), t, nobody)).toBeNull();
    expect(roadToClear(c.plan, new Map([[a, coming(3)]]), t, nobody)).toBe(a);
    const plan: SignalPlan = { ...c.plan, call: { ...withGreenNow(c.plan, a, t).call!, urgent: true } };
    const green = t + greenIn(plan, a, t);
    expect(green - t).toBeLessThan(SIGNAL_AMBER_SEC + Math.max(...plan.clearSec.flat()) + 0.1);
    for (let s = t; s < t + ON_CALL.holdSec; s += 0.25) expect(roadToClear(plan, new Map([[b, coming(1)]]), s, nobody)).toBeNull();
    expect(roadToClear(plan, new Map([[b, coming(1)]]), Math.max(t + ON_CALL.holdSec, green + ON_CALL.leastGreenSec) + 0.1, nobody)).toBe(b);
  });

  test('a plan of the level keeps its order, and the seconds it sets are never cut short', () => {
    const node = c.nodes[0];
    const place = (w: WayIn) => ({ x: node.x + w.road.ux * 25, z: node.z + w.road.uz * 25 });
    // Three turns: one road by itself, the one across from it, then the others.
    const own = all([{ at: { x: node.x, z: node.z }, phases: [{ roads: [place(first[0])], greenSec: 12 }, { roads: [place(first[1])] }, { roads: other.map(place) }] }]).find((x) => x.nodes[0].id === node.id)!;
    expect(own.plan.own).toBe(true);
    const random = createRng(3);
    const monitor = new Monitor(own, 0.1);
    let calls = 0;
    for (let k = 0; k < 12000; k++) {
      const t = 500 + k * 0.1;
      const demand = new Map(own.ways.filter(() => random() < 0.3).map((w) => [w.key, waiting()] as const));
      const key = k % 3 ? null : roadToServe(own.plan, demand, t, nobody);
      if (key !== null) {
        const { before: _, ...now } = withGreenNow(own.plan, key, t).call!;
        own.plan.call = now;
        calls++;
      }
      monitor.look(t);
    }
    expect(calls).toBeGreaterThan(5);
    const order = monitor.greens.map((g) => own.plan.phaseOf[own.ways[g.way].key]).filter((p, i, all) => p !== all[i - 1]);
    order.forEach((p, i) => i > 0 && expect(p).toBe((order[i - 1] + 1) % 3));
    for (const g of monitor.greens.slice(4)) if (own.plan.phaseOf[own.ways[g.way].key] === 0) expect(g.sec).toBeGreaterThan(12 - 0.2);
  });
});

describe.each(['midtown', 'chicago'])('driving in %s', (cityId) => {
  const level = getLevel(cityId);
  const start = () => {
    const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const crossings = crossingsOf(sim.city.roadGraph);
    const near = crossings.filter((c) => c.nodes[0].neighbors.length >= 4).sort((a, b) => Math.hypot(a.nodes[0].x, a.nodes[0].z) - Math.hypot(b.nodes[0].x, b.nodes[0].z))[0].nodes[0];
    sim.settleAtPose(near.x + 14, near.z + 14, 0, undefined, false);
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    return { sim, crossings };
  };
  const lightsAt = (crossings: Crossing[], t: number): string => crossings.map((c) => c.ways.map((w) => plannedLight(c.plan, w.key, t)[0]).join('')).join(' ');

  test('the lights change for the cars there are, safely; nobody gets green with people in front; a rewind shows them as they were', () => {
    const { sim, crossings } = start();
    const monitors = crossings.map((c) => new Monitor(c, DT));
    const was: { t: number; lights: string }[] = [];
    let calls = 0;
    const last = new Map<SignalPlan, unknown>();
    for (let i = 0; i < 60 * 60; i++) {
      sim.step(DT);
      const t = sim.elapsedTime;
      if (i % 6 === 0) was.push({ t, lights: lightsAt(crossings, t) });
      for (const m of monitors) m.look(t);
      for (const { plan } of crossings) {
        if (!plan.call || last.get(plan) === plan.call) continue;
        last.set(plan, plan.call);
        calls++;
        const { phase } = plan.call.runs[plan.call.runs.length - 1];
        for (const id of sim.ecs.query(PedestrianBrainComponent)) {
          const { crossing, walkT } = sim.ecs.requireComponent(id, PedestrianBrainComponent);
          // They were looked at before this step's walk: who sets out now has seen the change.
          if (crossing?.node.signals !== plan || walkT < 0.05 || walkT > 0.95) continue;
          expect(crossing.span.stops?.some((key) => plan.phaseOf[key] === phase) ?? false).toBe(false);
        }
      }
    }
    expect(calls).toBeGreaterThan(10);
    for (const { t, lights } of was.slice(-250)) expect(lightsAt(crossings, t)).toBe(lights);

    expect(sim.beginRewind()).toBe(true);
    for (let i = 0; i < 120; i++) sim.stepRewind(DT);
    sim.resumeRewind();
    const back = sim.elapsedTime;
    expect(back).toBeLessThan(was[was.length - 1].t - 2);
    sim.step(DT);
    for (const { plan } of crossings) if (plan.call) expect(plan.call.fromSec).toBeLessThanOrEqual(sim.elapsedTime);
    for (const { t, lights } of was) if (t > back - 15 && t < back) expect(lightsAt(crossings, t)).toBe(lights);
  }, 60_000);

  test('where the server drives the player, and in a time trial, all lights follow their plan', () => {
    const { sim, crossings } = start();
    sim.agentCollisions = false;
    for (let i = 0; i < 20 * 60; i++) sim.step(DT);
    for (const { plan } of crossings) expect(plan.call).toBeUndefined();
  }, 30_000);

  test.each([true, false])('a cop in a chase gets green ahead only if the police are on call: %p', (onCall) => {
    const { sim, crossings } = start();
    const c = crossings.find((x) => x.nodes.length === 1 && x.ways.length === 4 && x.ways.every((w) => w.road.fullM > 80 && Math.abs(w.road.node.y ?? 0) < 0.1))!;
    const { road, key } = c.ways[0];
    const id = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent).find((e) => sim.ecs.getComponent(e, ActiveComponent)?.active !== false)!;
    const { body } = sim.ecs.requireComponent(id, KinematicBodyComponent);
    const cop = sim.ecs.requireComponent(id, PoliceBrainComponent);
    const { signals } = sim as unknown as { signals: { policeOnCall: boolean; update(w: typeof sim.ecs, ctx: { dt: number; elapsedTime: number }): void } };
    // As the game is, they are not.
    expect(signals.policeOnCall).toBe(false);
    signals.policeOnCall = onCall;
    Object.assign(cop, CHASING);
    Object.assign(body.position, { x: road.node.x + road.ux * 70 + road.uz * 3, z: road.node.z + road.uz * 70 - road.ux * 3, y: 0.65 });
    body.headingRad = Math.atan2(road.ux, road.uz);
    Object.assign(body.velocity, { x: -road.ux * 22, z: -road.uz * 22 });
    const ahead = junctionInFront(sim.city.roadGraph, body.position, 0, body.headingRad)!;
    expect(approachKey(ahead.approach.from, ahead.approach.node.id)).toBe(key);
    // Just as the others have had theirs for a while.
    const slot = c.plan.slots.find((s) => s.phase !== c.plan.phaseOf[key])!;
    const t = c.plan.cycleSec * 9 - c.plan.offsetSec + slot.at + ON_CALL.leastGreenSec + 0.1;
    for (let i = 0; i < 30; i++) signals.update(sim.ecs, { dt: DT, elapsedTime: t + i * DT });
    if (!onCall) {
      expect(c.plan.call).toBeUndefined();
      // Nor does it count as a car that waits: standing at the line it is not seen either.
      Object.assign(body.position, { x: road.node.x + road.ux * (ahead.approach.stopM + 4) + road.uz * 3, z: road.node.z + road.uz * (ahead.approach.stopM + 4) - road.ux * 3 });
      Object.assign(body.velocity, { x: 0, z: 0 });
      for (let i = 30; i < 15 * 60; i++) signals.update(sim.ecs, { dt: DT, elapsedTime: t + i * DT });
      expect(c.plan.call).toBeUndefined();
      // On patrol the same car is.
      Object.assign(cop, ON_PATROL);
      for (let i = 15 * 60; i < 60 * 60; i++) signals.update(sim.ecs, { dt: DT, elapsedTime: t + i * DT });
      expect(c.plan.call).toBeDefined();
      return;
    }
    expect(c.plan.call?.urgent).toBe(true);
    expect(plannedLight(c.plan, key, c.plan.call!.fromSec + SIGNAL_AMBER_SEC + Math.max(...c.plan.clearSec.flat()) + 0.1)).toBe('green');
  }, 30_000);
});
