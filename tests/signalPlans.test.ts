import { describe, expect, test } from 'bun:test';
import { bakeLevel, type CityRoadNode } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import { mayStartCrossing } from '@metro/sim/game/crosswalks';
import { approachOf, junctionRoads, MOUTH_TO_BAR_M } from '@metro/sim/game/junctions';
import { addRoadPaths, type CityRoadEdge } from '@metro/sim/game/roadNetwork';
import { conflictsOf, crossingGroups, longestRed, planFaults, planSignals, waysIn, withGreenNow } from '@metro/sim/game/signalPlans';
import { isSignalized, plannedLight, plannedRedLeft, SIGNAL_ALL_RED_SEC, SIGNAL_AMBER_SEC, SIGNAL_CYCLE_SEC, SIGNAL_GREEN_SEC } from '@metro/sim/game/trafficRules';

const { closeCars, carM, minGreenSec, maxRedSec } = STREET_RULES.signals.plan;

/** Every crossing with lights of a city, with its roads and who may not go with whom. */
function crossingsOf(level: ReturnType<typeof getLevel>) {
  const bake = bakeLevel(level, GAME_CONTENT);
  const { nodes, edges } = bake.roadGraph;
  const roads = junctionRoads(nodes, edges!);
  const crossings = crossingGroups(nodes, roads).map((group) => {
    const ways = waysIn(group, roads);
    return { group, ways, plan: nodes[group[0]].signals!, conflicts: conflictsOf(ways, roads) };
  });
  return { bake, nodes, roads, crossings: crossings.filter((c) => c.ways.length > 0) };
}

describe.each(['midtown', 'chicago', 'midtown-classic'])('light plans of %s', (cityId) => {
  const { bake, nodes, roads, crossings } = crossingsOf(getLevel(cityId));

  test('no two roads that cross or merge have green or amber together, and it is clear in between', () => {
    for (const { ways, plan, conflicts } of crossings) {
      expect(planFaults(plan, ways, conflicts)).toEqual([]);
      // And looked at from outside, over a whole cycle.
      for (let t = 0; t < plan.cycleSec; t += 0.5) {
        const open = ways.map((w, i) => (plannedLight(plan, w.key, t) === 'red' ? -1 : i)).filter((i) => i >= 0);
        for (const i of open) for (const j of open) expect(conflicts[i][j]).toBeNull();
      }
    }
  });

  test('every road gets green in every cycle, and all cycles go together', () => {
    for (const { ways, plan } of crossings) {
      expect(plan.cycleSec % SIGNAL_CYCLE_SEC).toBe(0);
      expect(plan.cycleSec).toBeLessThanOrEqual(SIGNAL_CYCLE_SEC * 2);
      for (const w of ways) {
        expect(plan.slots.some((s) => s.phase === plan.phaseOf[w.key] && s.greenSec >= minGreenSec - 1e-9)).toBe(true);
        expect(longestRed(plan, [w.key])).toBeLessThanOrEqual(maxRedSec);
      }
    }
  });

  test('crossings too close to wait between are one, with no light, no stop line and one crosswalk at most inside', () => {
    const apart = new Set<number>();
    for (const r of [...roads.values()].flat()) {
      if (r.end === r.node.id || !roads.has(r.end) || !isSignalized(r.node) || !isSignalized(nodes[r.end])) continue;
      if (!r.joins) {
        if (r.lengthM - r.mouthM - MOUTH_TO_BAR_M < closeCars * carM) apart.add(Math.min(r.node.id, r.end));
        continue;
      }
      expect(nodes[r.end].signals).toBe(r.node.signals!);
      expect(approachOf(bake.roadGraph, r.to, r.node.id)?.stopM ?? Infinity).toBe(Infinity);
      expect(bake.signalHeads.some((h) => h.node === r.node && h.from === r.to)).toBe(false);
      const over = bake.roadGraph.crosswalks!.filter(({ span: { a, b } }) => {
        const along = ((a.x + b.x) / 2 - r.node.x) * r.ux + ((a.z + b.z) / 2 - r.node.z) * r.uz;
        const at = r.at(Math.max(0, Math.min(r.fullM, along)))!;
        return along > 0 && along < r.fullM && Math.hypot((a.x + b.x) / 2 - at.x, (a.z + b.z) / 2 - at.z) < 0.5;
      });
      expect(over.length).toBeLessThanOrEqual(1);
    }
    // Only one group in Chicago had to be split: with a fourth crossing somebody would wait over a minute.
    expect(apart.size).toBeLessThanOrEqual(cityId === 'chicago' ? 1 : 0);
  });

  test('people get to go at every crosswalk with lights but those too wide for one red', () => {
    const never = bake.roadGraph.crosswalks!.filter((c) => {
      if (!c.node.signals) return false;
      for (let t = 0; t < c.node.signals.cycleSec; t += 0.25) if (mayStartCrossing(c.node, c.span, t)) return false;
      return true;
    });
    // Two of Midtown and one of Chicago are 35 m wide: they never could be crossed in one go.
    for (const c of never) expect(Math.hypot(c.span.a.x - c.span.b.x, c.span.a.z - c.span.b.z)).toBeGreaterThan(34);
  });
});

describe('odd layouts', () => {
  type Path = { points: [number, number][]; widthM: number };
  const star = (degrees: number[], x = 0, z = 0): Path[] => degrees.map((d) => ({ points: [[x, z], [x + 150 * Math.cos((d * Math.PI) / 180), z + 150 * Math.sin((d * Math.PI) / 180)]], widthM: 16 }));
  const layouts: Record<string, Path[]> = {
    'five roads': star([0, 72, 144, 216, 288]),
    'two almost parallel roads': star([0, 14, 90, 180]),
    'three roads from one side': star([0, 25, 50, 200]),
    'seven roads': star([0, 50, 100, 150, 200, 250, 300]),
    'five crossings in a tight chain, each with roads of its own': [
      { points: [[-200, 0], [260, 0]], widthM: 16 },
      ...[0, 34, 68, 102, 136].flatMap((x) => star([70, 250, 300], x)),
    ],
  };
  test.each(Object.keys(layouts))('%s: a safe plan, and green for everyone', (name) => {
    const nodes: CityRoadNode[] = [];
    const edges: CityRoadEdge[] = [];
    addRoadPaths(nodes, edges, layouts[name]);
    const roads = junctionRoads(nodes, edges);
    expect(planSignals(nodes, roads)).toEqual([]);
    let ways = 0;
    for (const group of new Set(nodes.map((n) => n.signals).filter((p) => p !== undefined))) {
      const mine = waysIn(nodes.filter((n) => n.signals === group).map((n) => n.id), roads);
      ways += mine.length;
      expect(planFaults(group, mine, conflictsOf(mine, roads))).toEqual([]);
      for (const w of mine) expect(group.slots.some((s) => s.phase === group.phaseOf[w.key] && s.greenSec >= minGreenSec - 1e-9)).toBe(true);
    }
    expect(ways).toBeGreaterThan(3);
  });
});

describe('the lights of one crossing', () => {
  const level = getLevel('midtown-classic');
  const city = crossingsOf(level);
  // Four roads, two phases.
  const plain = city.crossings.find((c) => c.ways.length === 4 && c.plan.clearSec.length === 2)!;
  const node = city.nodes[plain.group[0]];
  const place = (w: (typeof plain.ways)[number]) => ({ x: node.x + w.road.ux * 25, z: node.z + w.road.uz * 25 });
  const at = { x: node.x, z: node.z };
  const again = (signals: NonNullable<typeof level.signals>) => {
    const { bake, crossings } = crossingsOf({ ...level, signals });
    return { faults: bake.signalFaults, crossing: crossings.find((c) => c.group[0] === node.id)! };
  };
  const phase = (n: number) => plain.ways.filter((w) => plain.plan.phaseOf[w.key] === n);

  test('a plain one has the two phases and the times it always had', () => {
    expect(plain.plan.cycleSec).toBe(SIGNAL_CYCLE_SEC);
    for (const s of plain.plan.slots) expect(s.greenSec).toBeCloseTo(SIGNAL_GREEN_SEC, 5);
    expect(phase(0).length).toBe(2);
  });

  test('a level can give one its own order and lengths: the other roads follow by themselves', () => {
    // Only one road is named; the rest has to fit round it.
    const [first] = phase(1);
    const { faults, crossing } = again([{ at, phases: [{ roads: [place(first)], greenSec: 13 }] }]);
    expect(faults).toEqual([]);
    expect(crossing.plan.phaseOf[first.key]).toBe(0);
    expect(crossing.plan.slots[0].greenSec).toBeGreaterThanOrEqual(13 - 1e-9);
    expect(crossing.plan.slots[1].greenSec).toBeLessThan(SIGNAL_GREEN_SEC);
    expect(planFaults(crossing.plan, crossing.ways, crossing.conflicts)).toEqual([]);
  });

  test('a plan that is not safe or not possible is refused, and the crossing keeps its own', () => {
    const crossing = [place(phase(0)[0]), place(phase(1)[0])];
    const unsafe = again([{ at, phases: [{ roads: crossing }] }]);
    expect(unsafe.faults[0]).toContain('green together');
    expect(unsafe.crossing.plan).toEqual(plain.plan);
    expect(again([{ at, phases: [{ roads: [crossing[0]], greenSec: 60 }, { roads: [crossing[1]], greenSec: 60 }] }]).faults[0]).toContain('do not fit');
    expect(again([{ at: { x: 1e5, z: 0 }, phases: [{ roads: [crossing[0]] }] }]).faults[0]).toContain('no crossing');
  });

  test('the monitor finds a plan with too short a pause', () => {
    const plan = structuredClone(plain.plan);
    plan.slots[1].at -= SIGNAL_ALL_RED_SEC;
    expect(planFaults(plan, plain.ways, plain.conflicts).length).toBeGreaterThan(0);
  });

  test('green on request: the running phase ends properly, and the plan goes on where it would have been', () => {
    for (const { ways, plan, conflicts } of [plain, ...city.crossings.slice(0, 3), ...crossingsOf(getLevel('midtown')).crossings.filter((c) => c.plan.clearSec.length > 2)]) {
      for (const w of ways) {
        for (let t = 100; t < 100 + plan.cycleSec; t += 1.3) {
          const called = withGreenNow(plan, w.key, t);
          const last = ways.map(() => ({ light: 'red', since: -Infinity }));
          let greenAfter = Infinity;
          for (let s = t - 20; s < t + 80; s += 0.1) {
            const lights = ways.map((o) => plannedLight(called, o.key, s));
            lights.forEach((light, i) => {
              if (light === last[i].light) return;
              // Never from green straight to red, nor back from amber.
              expect(`${last[i].light} ${light}`).toMatch(/^(red (green|amber)|green amber|amber red)$/);
              if (last[i].light !== 'red' || light === 'green') expect(s - last[i].since).toBeGreaterThan(light === 'red' ? SIGNAL_AMBER_SEC - 0.2 : 0);
              if (light === 'green') ways.forEach((_, j) => conflicts[j][i] !== null && last[j].light === 'red' && expect(s - last[j].since).toBeGreaterThan(conflicts[j][i]! - 0.2));
              last[i] = { light, since: s < t - 19.95 ? -Infinity : s };
            });
            lights.forEach((l, i) => l !== 'red' && lights.forEach((o, j) => o !== 'red' && expect(conflicts[i][j]).toBeNull()));
            if (s >= t && plannedLight(called, w.key, s) === 'green') greenAfter = Math.min(greenAfter, s - t);
            if (called.call && s > called.call.untilSec) expect(lights).toEqual(ways.map((o) => plannedLight(plan, o.key, s)));
          }
          expect(greenAfter).toBeLessThan(SIGNAL_AMBER_SEC + Math.max(...plan.clearSec.flat()) * 2 + 0.2);
        }
      }
    }
  }, 60_000);

  test('how long red still lasts agrees with the light', () => {
    for (const plan of [plain.plan, withGreenNow(plain.plan, phase(1)[0].key, 101)]) {
      for (let t = 101; t < 160; t += 0.7) {
        const { key } = phase(1)[0];
        const left = plannedRedLeft(plan, key, t);
        if (left === 0) expect(plannedLight(plan, key, t)).not.toBe('red');
        else {
          expect(plannedLight(plan, key, t + left - 0.01)).toBe('red');
          expect(plannedLight(plan, key, t + left + 0.01)).toBe('green');
        }
      }
    }
  });
});
