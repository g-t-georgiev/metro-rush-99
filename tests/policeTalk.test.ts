import { describe, expect, test } from 'bun:test';
import { type PoliceRadio, PoliceRadio as Schema, RADIO_KINDS } from '@metro/content';
import type { PoliceRadioEvent, RadioUnit } from '@metro/sim/ecs/events';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { StreetNames } from '@metro/sim/game/streetNames';
import { POLICE_RADIO } from '@metro/sim/game/content/policeRadio';
import { compassOf, PoliceRadioTalk } from '../src/game/policeRadio';
import { northOnRim, projectToRadar } from '../src/ui/minimap/radarMath';

const nameOf = (id: string): string => (id === 'police_bulwark' ? 'Bulwark' : 'Arrow');
/** Two streets that cross at (0, 0): Spring Street from north to south, 5th Street from west to east. */
const TOWN = new StreetNames({
  nodes: [[0, -200], [0, 0], [0, 200], [-200, 0], [200, 0]].map(([x, z], id) => ({ id, x, z })) as never,
  edges: [[0, 1, 'South Spring Street'], [1, 2, 'South Spring Street'], [3, 1, 'West 5th Street'], [1, 4, 'West 5th Street']].map(([a, b, name]) => ({ a, b, name, halfWidth: 8 })) as never,
});
const NOWHERE = new StreetNames({ nodes: [], edges: [] });
const car = (over: Partial<RadioUnit> = {}): RadioUnit => ({ no: 12, special: '', x: 150, y: 0, z: 0, vx: -15, vz: 0, ...over });
const event = (kind: PoliceRadioEvent['kind'], part: PoliceRadioEvent['part'], over: Partial<PoliceRadioEvent> = {}): PoliceRadioEvent => ({
  kind, part, unit: car(), place: { x: 0, y: 0, z: -100 }, suspect: { x: 0, y: 0, z: -100, vx: 0, vz: -20 }, ...over });
/** Everything that may be said of it. */
function all(streets: StreetNames, e: PoliceRadioEvent, radio: PoliceRadio = POLICE_RADIO): Set<string> {
  const said = new Set<string>();
  for (let i = 0; i < 40; i++) {
    const words = new PoliceRadioTalk(streets, radio, nameOf, () => (i % 20) / 20).say(e, { x: 0, z: 200 });
    if (words) said.add(`${words.who}: ${words.text}`);
  }
  return said;
}

describe('the words of the police radio', () => {
  test('name the street, and the way by the compass', () => {
    expect(all(TOWN, event('seen', 'call'))).toContain('Unit 12: In pursuit on Spring near 5th, heading north.');
    expect(all(TOWN, event('sent', 'call'))).toContain("Dispatch: Unit 12, you're needed on Spring near 5th.");
    expect(all(TOWN, event('sent', 'answer'))).toContain('Unit 12: On my way, heading west on 5th.');
    expect(all(TOWN, event('special', 'answer', { unit: car({ special: 'police_arrow', no: 31 }) }))).toContain('Arrow 31: Copy. I\'m heading west on 5th.');
  });

  test('without a street name they say how far and which way, and never "undefined"', () => {
    expect(all(NOWHERE, event('block', 'call'))).toContain('Dispatch: Unit 12, close the road 300 m north.');
    expect(all(NOWHERE, event('sent', 'answer'))).toContain('Unit 12: On my way, heading west.');
  });

  test('a car says only what is so: no way for one that stands, "close" only near the place', () => {
    const standing = all(TOWN, event('sent', 'answer', { unit: car({ vx: 0 }) }));
    expect([...standing]).toEqual(['Unit 12: Copy, on my way.']);
    const near = all(TOWN, event('sent', 'answer', { unit: car({ x: 0, z: -100 + POLICE_RADIO.closeM - 1 }) }));
    const far = all(TOWN, event('sent', 'answer', { unit: car({ x: 0, z: -100 + POLICE_RADIO.closeM + 1 }) }));
    expect(near).toContain("Unit 12: I'm close. Be right there.");
    for (const line of far) expect(line).not.toMatch(/close|corner/);
    // And nobody speaks for a car that is not there.
    expect(all(TOWN, event('lost', 'call', { unit: null }))).toEqual(new Set());
  });

  test('a freeway has its article', () => {
    const road = new StreetNames({ nodes: [{ id: 0, x: -200, z: 0 }, { id: 1, x: 200, z: 0 }] as never, edges: [{ a: 0, b: 1, name: 'Harbor Freeway', halfWidth: 8 }] as never });
    expect(all(road, event('lost', 'call', { place: { x: 0, y: 0, z: 0 } }))).toContain('Unit 12: I lost them on the Harbor Freeway.');
    expect(all(road, event('sent', 'answer', { place: { x: 900, y: 0, z: 0 } }))).toContain('Unit 12: Copy, heading west on the Harbor Freeway.');
  });

  test('do not repeat a wording at once', () => {
    const talk = new PoliceRadioTalk(TOWN, POLICE_RADIO, nameOf);
    let last = '';
    for (let i = 0; i < 30; i++) {
      const { text } = talk.say(event('block', 'answer'), { x: 0, z: 0 })!;
      expect(text).not.toBe(last);
      last = text;
    }
  });

  test('north is north on the small map as well', () => {
    const view = { centerX: 0, centerZ: 0, headingRad: 0.6, cx: 0, cy: 0, radiusPx: 100, pxPerMeter: 1 };
    const [on, rim] = [projectToRadar(view, 0, -100), northOnRim(view, 0)];
    expect(compassOf(0, -100)).toBe('north');
    expect(on.x).toBeCloseTo(rim.x, 6);
    expect(on.y).toBeCloseTo(rim.y, 6);
    expect([compassOf(1, 0), compassOf(0, 1), compassOf(-1, 0), compassOf(-1, -1)]).toEqual(['east', 'south', 'west', 'northwest']);
  });

  test('there is something to say for all that happens, wherever it does in both cities, and it fits a phone', () => {
    for (const id of ['midtown', 'chicago']) {
      const { roadGraph } = bakeLevel(getLevel(id), GAME_CONTENT);
      const { nodes, edges = [] } = roadGraph;
      const streets = new StreetNames(roadGraph);
      // The middles of the roads with the longest names, and some with none.
      const spots = [...edges.filter((e) => e.name).sort((a, b) => b.name!.length - a.name!.length).slice(0, 60), ...edges.filter((e) => !e.name).slice(0, 20)].map((e) => {
        const [a, b] = [nodes[e.a], nodes[e.b]];
        return { x: (a.x + b.x) / 2, y: ((a.y ?? 0) + (b.y ?? 0)) / 2, z: (a.z + b.z) / 2 };
      });
      for (const place of spots) {
        const unit = car({ ...place, no: 58, special: 'police_bulwark', vx: 10, vz: 10 });
        for (const kind of RADIO_KINDS) {
          for (const part of ['call', 'answer'] as const) {
            if (!POLICE_RADIO.lines[kind][part]) continue;
            for (const r of [0, 0.5, 0.99]) {
              const words = new PoliceRadioTalk(streets, POLICE_RADIO, nameOf, () => r).say(event(kind, part, { unit, place, suspect: { ...place, vx: 9, vz: -9 } }), { x: place.x, z: place.z });
              expect(words).not.toBeNull();
              expect(`${words!.who}: ${words!.text}`.length).toBeLessThanOrEqual(POLICE_RADIO.maxChars);
              expect(words!.text).not.toMatch(/[{}]|undefined|\bleft\b|\bright (of|side)/);
            }
          }
        }
      }
    }
  }, 60_000);

  test('a line with an unknown blank, or none that always fits, is refused', () => {
    const broken = (say: string[]) => Schema.safeParse({ ...POLICE_RADIO, lines: { ...POLICE_RADIO.lines, wrecked: { call: { by: 'dispatch', say } } } }).success;
    expect(broken(['a', 'b', 'c'])).toBe(true);
    expect(broken(['a', 'b', 'c {street}'])).toBe(false);
    expect(broken(['a {place}', 'b {place}', 'c {place}'])).toBe(false);
  });
});
