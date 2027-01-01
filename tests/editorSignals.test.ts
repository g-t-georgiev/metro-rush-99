import { describe, expect, test } from 'bun:test';
import { formatContentJson, Level } from '@metro/content';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import { longestRed, planFaults } from '@metro/sim/game/signalPlans';
import { describeEdit } from '../src/editor/editNames';
import type { EditResult, LevelDoc } from '../src/editor/levelEdits';
import { bundledLevelFile } from '../src/editor/levelSource';
import { automaticTurns, clearLights, crossingAt, type LightCrossing, lightCrossings, lightPlan, type LightTurn, moveRoad, moveTurn, setGreen, setLights, turnsNow } from '../src/editor/signalEdits';

const { minGreenSec, maxRedSec } = STREET_RULES.signals.plan;
const ok = (r: EditResult): LevelDoc => {
  if (!r.ok) throw new Error(r.error);
  return r.doc;
};
const open = (doc: LevelDoc) => {
  const bake = bakeLevel(Level.parse(doc), GAME_CONTENT);
  return { doc, bake, crossings: lightCrossings(doc, bake) };
};
const file = (id: string): LevelDoc => structuredClone(bundledLevelFile(id)!.data) as LevelDoc;
const cities = Object.fromEntries(['midtown', 'chicago', 'midtown-classic'].map((id) => [id, open(file(id))]));
const phasesOf = (c: LightCrossing) => new Set(automaticTurns(c).map((t) => [...t.roads].sort().join())).size;
const all = Object.values(cities).flatMap((city) => city.crossings);

describe.each(Object.keys(cities))('the lights of %s in the editor', (id) => {
  const { doc, bake, crossings } = cities[id];

  test('every crossing shows the plan the game runs, with a letter for each road', () => {
    expect(crossings.length).toBeGreaterThan(20);
    for (const c of crossings) {
      const { plan, faults, automatic } = lightPlan(c, turnsNow(c));
      expect(faults).toEqual([]);
      // Written down as it is, it comes to the very same lights.
      expect(automatic).toBe(true);
      expect(plan!.cycleSec).toBe(bake.roadGraph.nodes[c.nodes[0].id].signals!.cycleSec);
      expect([...c.letters].sort()).toEqual(c.letters.map((_, i) => String.fromCharCode(65 + i)));
    }
  });

  test('looking at it, or setting what the game does anyway, leaves the file as it is', () => {
    const before = formatContentJson(doc);
    for (const c of crossings) {
      expect(ok(setLights(doc, c, turnsNow(c)))).toBe(doc);
      expect(ok(clearLights(doc, c))).toBe(doc);
    }
    expect(formatContentJson(doc)).toBe(before);
  });
});

describe('moving roads between phases', () => {
  test('whoever crosses the road leaves: no two that cross ever share a phase, and none gets lost', () => {
    for (const c of all) {
      const turns = automaticTurns(c);
      for (let road = 0; road < c.ways.length; road++) {
        for (const to of [null, ...turns.keys()]) {
          const next = moveRoad(c, turns, road, to);
          expect([...new Set(next.flatMap((t) => t.roads))].sort((a, b) => a - b)).toEqual([...c.ways.keys()]);
          for (const t of next) for (const a of t.roads) for (const b of t.roads) expect(c.conflicts[a][b]).toBeNull();
          if (to !== null && !turns[to].roads.includes(road)) expect(next.some((t) => t.roads.includes(road) && turns[to].roads.every((r) => t.roads.includes(r) || c.conflicts[r][road] !== null))).toBe(true);
          for (const f of lightPlan(c, next).faults) expect(f.text).not.toContain('green together');
        }
      }
    }
  });

  test('a road that crosses everyone there changes places with them', () => {
    const c = all.find((x) => x.ways.length === 4 && phasesOf(x) === 2)!;
    const [first, second] = automaticTurns(c);
    const next = moveRoad(c, automaticTurns(c), second.roads[0], 0);
    expect(next[0].roads).toContain(second.roads[0]);
    // Those who had it before go where they fit, all of them.
    expect(next.slice(1).flatMap((t) => t.roads)).toEqual(expect.arrayContaining(first.roads));
  });

  test('a road can have a phase of its own, and goes back', () => {
    const c = all.find((x) => x.ways.length === 4 && phasesOf(x) === 2)!;
    const turns = automaticTurns(c);
    const [road, other] = turns[1].roads;
    const alone = moveRoad(c, turns, road, null);
    expect(alone.map((t) => t.roads)).toEqual([turns[0].roads, [other], [road]]);
    expect(moveRoad(c, alone, road, 1).map((t) => t.roads)).toEqual(turns.map((t) => t.roads));
  });

  test('a phase that has two turns changes in both', () => {
    const c = all.find((x) => automaticTurns(x).length > phasesOf(x) && automaticTurns(x)[0].roads.length > 1)!;
    const turns = automaticTurns(c);
    expect(turns[2].roads).toEqual(turns[0].roads);
    const road = turns[0].roads[1];
    const next = moveRoad(c, turns, road, null);
    expect(next.filter((t) => t.roads.includes(road)).length).toBe(1);
    expect(next[2].roads).toEqual(next[0].roads);
  });
});

describe('order and seconds', () => {
  const { doc, crossings } = cities['midtown-classic'];
  const c = crossings.find((x) => x.ways.length === 4)!;
  const turns = turnsNow(c);

  test('the order is the one asked for, and the city has it once it is built again', () => {
    const turned = moveTurn(turns, 0, 1);
    expect(turned.map((t) => t.roads)).toEqual([turns[1].roads, turns[0].roads]);
    const longer = setGreen(turned, 0, 11);
    const want = lightPlan(c, longer);
    expect(want.automatic).toBe(false);
    const next = open(ok(setLights(doc, c, longer)));
    expect(next.bake.signalFaults).toEqual([]);
    const again = crossingAt(next.crossings, c.nodes[0].x, c.nodes[0].z, 1)!;
    expect(turnsNow(again)).toEqual(longer);
    expect(again.nodes[0].signals).toEqual(want.plan!);
    expect(want.plan!.slots[0].greenSec).toBeCloseTo(11, 5);
    // All others stay as they are.
    expect(next.crossings.filter((x) => x.own).length).toBe(1);
  });

  test('one turn always takes what is left, so the seconds are the ones asked for', () => {
    const both = setGreen(setGreen(turns, 0, 11), 1, 6);
    expect(both.map((t) => t.greenSec)).toEqual([undefined, 6]);
    expect(lightPlan(c, both).plan!.slots[1].greenSec).toBeCloseTo(6, 5);
    expect(setGreen(both, 1, undefined)).toEqual(turns);
  });

  test('seconds set by hand are kept, even the ones it has anyway: waiting cars may not cut them short', () => {
    const { greenSec } = lightPlan(c, turns).plan!.slots[0];
    const kept = lightPlan(c, setGreen(turns, 0, greenSec));
    expect(kept.automatic).toBe(false);
    expect(kept.plan!.slots.map((s) => s.leastSec)).toEqual([greenSec, undefined]);
    const next = open(ok(setLights(doc, c, setGreen(turns, 0, greenSec))));
    expect(next.doc.signals).toHaveLength(1);
    expect(next.bake.roadGraph.nodes[c.nodes[0].id].signals!.own).toBe(true);
  });

  test('the same roads twice in a row are one turn', () => {
    const [a, b] = turns;
    const three: LightTurn[] = [a, b, a, { roads: [] }];
    expect(moveTurn(three.slice(0, 3), 1, 2)).toEqual([a, b]);
  });

  test('back to automatic, and undone, the file is as it was', () => {
    const before = formatContentJson(doc);
    const changed = ok(setLights(doc, c, setGreen(turns, 0, 11)));
    expect(describeEdit(doc, changed, GAME_CONTENT)).toBe('change traffic lights');
    expect(formatContentJson(doc)).toBe(before);
    const now = open(changed);
    const mine = crossingAt(now.crossings, c.nodes[0].x, c.nodes[0].z, 1)!;
    expect(formatContentJson(ok(clearLights(changed, mine)))).toBe(before);
    // The same by hand.
    expect(formatContentJson(ok(setLights(changed, mine, setGreen(turnsNow(mine), 0, undefined))))).toBe(before);
  });

  test('a second change replaces the first and leaves the other crossings alone', () => {
    const other = crossings.find((x) => x !== c && x.ways.length === 4)!;
    let now = open(ok(setLights(doc, c, setGreen(turns, 0, 11))));
    now = open(ok(setLights(now.doc, crossingAt(now.crossings, other.nodes[0].x, other.nodes[0].z, 1)!, setGreen(turnsNow(other), 0, 12))));
    now = open(ok(setLights(now.doc, crossingAt(now.crossings, c.nodes[0].x, c.nodes[0].z, 1)!, setGreen(turns, 0, 7))));
    expect(now.doc.signals!.map((s) => s.phases[0].greenSec)).toEqual([7, 12]);
  });
});

describe('plans that may not be', () => {
  const { doc, crossings } = cities['midtown-classic'];
  const c = crossings.find((x) => x.ways.length === 4)!;
  const turns = automaticTurns(c);
  const refused = (t: LightTurn[], at: number | undefined, text: string): void => {
    const { faults } = lightPlan(c, t);
    expect(faults.some((f) => f.turn === at && f.text.includes(text))).toBe(true);
    expect(setLights(doc, c, t).ok).toBe(false);
  };

  test('are refused with the reason, at the turn it is about', () => {
    refused([{ roads: [turns[0].roads[0], turns[1].roads[0]] }], 0, 'green together');
    refused(setGreen(turns, 1, minGreenSec - 1), 1, `at least ${minGreenSec} s`);
    refused(setGreen(turns, 0, 60), 1, `${maxRedSec} s is the most`);
    refused([{ ...turns[0], greenSec: 60 }, { ...turns[1], greenSec: 60 }], undefined, 'do not fit');
  });

  test('roads are called what the panel calls them', () => {
    const [f] = lightPlan(c, setGreen(turns, 0, 60)).faults;
    expect(f.text).toMatch(/^road [A-D] \(from the (north|south|east|west)\) waits \d+ s/);
  });

  test('a file that already has one still shows what it asks for', () => {
    const at = { x: c.nodes[0].x, z: c.nodes[0].z };
    const place = (w: number) => ({ x: at.x + c.ways[w].road.ux * 25, z: at.z + c.ways[w].road.uz * 25 });
    const now = open({ ...doc, signals: [{ at, phases: [{ roads: [place(turns[0].roads[0]), place(turns[1].roads[0])] }] }] });
    const bad = now.crossings.find((x) => x.own)!;
    expect(now.bake.signalFaults.length).toBeGreaterThan(0);
    expect(lightPlan(bad, turnsNow(bad)).faults[0].turn).toBe(0);
    expect(turnsNow(bad).flatMap((t) => t.roads).length).toBe(4);
    // The city runs its own instead.
    expect(planFaults(bad.nodes[0].signals!, bad.ways, bad.conflicts)).toEqual([]);
    expect(ok(clearLights(now.doc, bad)).signals).toBeUndefined();
  });
});

test('whatever a valid edit gives is safe and nobody waits too long', () => {
  let checked = 0;
  for (const c of all) {
    const turns = automaticTurns(c);
    for (const next of [moveTurn(turns, 0, turns.length - 1), setGreen(turns, 0, 8), moveRoad(c, turns, 0, null)]) {
      const { plan, faults } = lightPlan(c, next);
      if (!plan || faults.length > 0) continue;
      checked++;
      expect(planFaults(plan, c.ways, c.conflicts)).toEqual([]);
      for (const w of c.ways) expect(longestRed(plan, [w.key])).toBeLessThanOrEqual(maxRedSec + 0.001);
    }
  }
  expect(checked).toBeGreaterThan(500);
});
