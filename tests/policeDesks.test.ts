import { describe, expect, test } from 'bun:test';
import { ActiveComponent, HelicopterComponent, KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { roadblockAt } from '@metro/sim/game/content/policeTuning';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { Simulation } from '@metro/sim/sim/Simulation';
import { CHASING, IN_BLOCK, ON_PATROL, WAITING } from './policeJobs';

/** A city whose usual cops all stand far off, on patrol; `put` places one that many meters from the player. */
function setup() {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.police.density = 1;
  sim.step(1 / 60);
  const brain = (id: number) => sim.ecs.requireComponent(id, PoliceBrainComponent);
  const at = (id: number) => sim.ecs.requireComponent(id, KinematicBodyComponent).body.position;
  const cops = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent);
  const usual = cops.filter((id) => !brain(id).reserve);
  const { x, z } = sim.vehicle.position;
  const put = (id: number, m: number) => Object.assign(at(id), { x: x + m, z });
  for (const id of usual) {
    put(id, 5_000);
    Object.assign(brain(id), ON_PATROL);
  }
  return { sim, ecs: sim.ecs, state: sim.police.state, control: sim.police.control, brain, at, usual, special: cops.filter((id) => brain(id).reserve), put };
}

describe('the desks of the control room', () => {
  test('a chase gets the nearest free car, one waiting at the curb too, and one call at a time', () => {
    const { ecs, state, control, brain, usual: [chaser, busy, near, further], put } = setup();
    Object.assign(state, { heatLevel: 4, chaseAgeSec: 60, chaseCandidates: [{ id: chaser, dist: 10, inSight: true }] });
    Object.assign(state.step, { felt: true, escape: null, immune: false });
    Object.assign(brain(chaser), CHASING);
    Object.assign(brain(busy), IN_BLOCK);
    Object.assign(brain(near), WAITING);
    put(busy, 60);
    put(near, 90);
    put(further, 120);
    control.calls.update(ecs, { dt: 1 / 60 });
    expect([busy, near, further].map((id) => brain(id).chasing)).toEqual([false, true, false]);
    control.calls.update(ecs, { dt: 1 / 60 });
    expect(brain(further).chasing).toBe(false);
    control.calls.update(ecs, { dt: state.tuning.dispatch.againSec });
    expect(brain(further).chasing).toBe(true);
  });

  test('a roadblock is manned in full or not at all, first by those furthest behind in the chase', () => {
    const { sim, ecs, state, control, brain, usual: [first, behind, free, other], put } = setup();
    const rules = roadblockAt(state.tuning, 3);
    const { x, z } = sim.vehicle.position;
    const site = { x: x + 300, z, dirX: 1, dirZ: 0 } as never;
    for (const id of [first, behind]) Object.assign(brain(id), CHASING);
    brain(first).role = 'primary';
    brain(behind).role = 'blocker';
    for (const [id, m] of [[first, 200], [behind, 180], [free, 260], [other, 200]]) put(id, m);
    expect(control.blocks.pick(ecs, site, 3, rules, () => false)).toEqual([behind, free, other]);
    expect(control.blocks.pick(ecs, site, 3, rules, (px) => px === x + 260)?.includes(free)).not.toBe(true);
    expect(control.blocks.pick(ecs, site, 99, rules, () => false)).toBeNull();
  });

  test('special cars come only in a chase that sees the player, one of each kind before the second of any', () => {
    const { ecs, state, control, brain, special } = setup();
    const kinds = special.map((id) => brain(id).reserve);
    Object.assign(state, { heatLevel: 4, anyChasing: true, searching: false });
    const first = control.specials.next(ecs, special, new Map(), false)!;
    const second = control.specials.next(ecs, special.filter((id) => id !== first), new Map([[brain(first).reserve, 1]]), false)!;
    expect(new Set(kinds).size).toBeGreaterThan(1);
    expect(brain(second).reserve).not.toBe(brain(first).reserve);
    expect(control.specials.next(ecs, special, new Map(), true)).toBeUndefined();
    state.searching = true;
    expect(control.specials.next(ecs, special, new Map(), false)).toBeUndefined();
  });

  test('a report sends the nearest free cars and calls off those sent before', () => {
    const { sim, ecs, state, control, brain, usual, put } = setup();
    const { cars } = state.tuning.hunt;
    usual.forEach((id, i) => put(id, 100 + i * 10));
    const { x, y, z } = sim.vehicle.position;
    const sent = () => usual.filter((id) => brain(id).hunting);
    control.searches.send(ecs, { x, y, z });
    expect(sent()).toEqual(usual.slice(0, cars));
    put(usual[0], 4_000);
    ecs.requireComponent(usual[1], ActiveComponent).active = false;
    control.searches.send(ecs, { x, y, z });
    expect(sent()).toEqual(usual.slice(2, 2 + cars));
    expect(brain(usual[0]).offRoute).toBe(true);
  });

  test('a car far behind is let go only where enough others are on the player', () => {
    const { sim, ecs, state, control, brain, usual: [a, b, late], put } = setup();
    for (const id of [a, b, late]) Object.assign(brain(id), CHASING);
    put(a, 20);
    put(b, 30);
    put(late, 250);
    Object.assign(state, { anyChasing: true, searching: false, wantedCars: 3 });
    const { backup } = control;
    const { afterSec } = state.tuning.catchUp;
    backup.count(ecs, [a, b, late], sim.vehicle.position, true);
    expect(backup.isBehind(brain(a), 20, afterSec)).toBe(false);
    expect(backup.isBehind(brain(late), 250, afterSec)).toBe(true);
    expect(backup.isSpare(ecs, late)).toBe(false);
    state.wantedCars = 2;
    expect(backup.isSpare(ecs, late)).toBe(true);
    expect(brain(late).chasing).toBe(false);
  });

  test('one on the chase gives up once nobody has seen the player for long enough, or when it is too far off', () => {
    const { ecs, state, control, brain, usual: [a, b] } = setup();
    state.step.loseAfterSec = 12;
    state.step.escape = null;
    for (const id of [a, b]) control.chase.join(ecs, id, 'seen');
    control.chase.review(ecs, a, 50, false, 11);
    expect(brain(a).chasing).toBe(true);
    control.chase.review(ecs, a, 50, true, 1);
    control.chase.review(ecs, a, 50, false, 11);
    expect(brain(a).chasing).toBe(true);
    control.chase.review(ecs, a, 50, false, 2);
    expect([brain(a).chasing, brain(a).searchTimer]).toEqual([false, state.tuning.lose.lingerSec]);
    control.chase.review(ecs, b, state.tuning.sight.dropOutM + 1, true, 1);
    expect(brain(b).order).toMatchObject({ job: 'patrol', why: 'too-far' });
  });

  test('everyone on the chase has a part: the nearest goes for the player, two come from the sides, the rest hold back', () => {
    const { ecs, state, control, brain, usual } = setup();
    const [a, b, c, d, blocked] = usual;
    for (const id of [a, b, c, d, blocked]) control.chase.join(ecs, id, 'seen');
    control.order(ecs, blocked, 'block', 'block');
    state.chaseCandidates.length = 0;
    [d, c, b, a].forEach((id, i) => state.chaseCandidates.push({ id, dist: 40 - i * 5, inSight: true }));
    control.chase.update(ecs);
    expect([a, b, c, d, blocked].map((id) => brain(id).role)).toEqual(['primary', 'flanker', 'flanker', 'blocker', 'blocker']);
    control.release(ecs, a, 'event');
    expect(brain(a).role).toBe('patrol');
    expect(state.anyChasing).toBe(true);
    for (const id of [b, c, d]) control.release(ecs, id, 'event');
    control.chase.update(ecs);
    expect(state.anyChasing).toBe(false);
  });

  test('an escape gets its cops, waiting until it starts; any other event has none and calls everyone off', () => {
    const { ecs, state, control, brain, usual } = setup();
    control.chase.join(ecs, usual[5], 'seen');
    control.events.clear(ecs);
    expect(brain(usual[5]).order).toMatchObject({ job: 'patrol', why: 'event' });
    const cops = control.events.planEscape(ecs, { cops: 3 });
    expect(cops).toEqual(usual.slice(0, 3));
    expect(state.escape).toEqual({ copCount: 3, started: false, toldSec: 0 });
    Object.assign(state.step, { escape: state.escape, escapeCops: 3, cops: usual });
    expect(cops.some((id) => brain(id).chasing)).toBe(false);
    control.events.startEscape(ecs);
    expect(usual.filter((id) => brain(id).chasing)).toEqual([...cops]);
    expect(control.events.planEscape(ecs, { cops: 3 }, true)).toHaveLength(3);
    expect(state.escape!.toldSec).toBe(state.tuning.escape.onRoad.toldSec);
    expect(control.events.planEscape(ecs, null)).toEqual([]);
    expect(state.escape).toBeNull();
  });

  test('as many cars are on duty as the density says, but never fewer than an escape or a hunt needs', () => {
    const { state, control: { events } } = setup();
    Object.assign(state.step, { escapeCops: 0, hunt: false });
    state.density = 0.5;
    expect(events.onDuty(10)).toBe(5);
    state.density = 0;
    expect(events.onDuty(10)).toBe(0);
    state.step.hunt = true;
    expect(events.onDuty(10)).toBe(state.tuning.hunt.cars);
    state.step.escapeCops = state.tuning.hunt.cars + 1;
    expect(events.onDuty(10)).toBe(state.tuning.hunt.cars + 1);
  });

  test('the helicopter is for the hottest chases outside of events, and goes home when it is over', () => {
    const { ecs, state, control: { air } } = setup();
    const { minHeat, staySec, loseSec } = state.tuning.helicopter;
    Object.assign(state, { heatLevel: minHeat, anyChasing: true });
    Object.assign(state.step, { felt: true, immune: false, escape: null, hunt: false });
    expect(air.isWanted()).toBe(true);
    state.heatLevel = minHeat - 1;
    expect(air.isWanted()).toBe(false);
    state.heatLevel = minHeat;
    state.step.hunt = true;
    expect(air.isWanted()).toBe(false);
    state.step.hunt = false;
    const h = Object.assign(new HelicopterComponent(), { phase: 'over', sees: false, unseenSec: loseSec + 1 });
    air.review(ecs, h, 1 / 60);
    expect(h.phase).toBe('searching');
    Object.assign(h, { sees: true });
    air.review(ecs, h, 1 / 60);
    expect(h.phase).toBe('over');
    h.overSec = staySec;
    air.review(ecs, h, 1);
    expect(h.phase).toBe('leaving');
  });
});
