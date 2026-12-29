import { describe, expect, test } from 'bun:test';
import { ContentFormat, missionSteps, parseContent, stepDoubts } from '@metro/content';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { missionChoices, populationChoices } from '../src/editor/fieldChoices';
import { gateMission, missionGates } from '../src/editor/gateEdits';
import { addCheckpoint, appendRouteCheckpoint, type LevelDoc, setMissionField } from '../src/editor/levelEdits';
import { bundledLevelFile, checkedEdit, openLevelData } from '../src/editor/levelSource';
import { errorTarget, levelWarnings, missionFault } from '../src/editor/levelWarnings';
import { MissionBlocks } from '../src/editor/MissionBlocks';
import { stepWords } from '../src/editor/missionWords';
import { missionFields, populationFields } from '../src/editor/schemaFields';
import { SchemaForm, starterValue } from '../src/editor/SchemaForm';
import { nextStep, splitIntoSteps, whyOneStep } from '../src/editor/stepEdits';

/** The city with every kind of mission, cut down to its markers and population. */
const city = (): LevelDoc => {
  const doc = bundledLevelFile('midtown')!.data as LevelDoc;
  return { ...doc, roads: { grid: { avenuesX: [-200, 0, 200], streetsZ: [-200, 0, 200] } }, surfaceZones: [], entities: doc.entities!.filter((e) => e.kind === 'marker') };
};
const at = (doc: LevelDoc, kind: string) => doc.missions!.findIndex((m) => m.kind === kind);
const ok = (r: { ok: boolean }) => {
  if (!r.ok) throw new Error((r as { error?: string }).error);
  return (r as unknown as { doc: LevelDoc }).doc;
};
const errorsOf = (doc: LevelDoc) => {
  const r = parseContent(doc, 'x.json', ContentFormat.Level);
  return r.ok ? [] : r.errors;
};

const HOT_CARGO = 'steps-hot-cargo';
describe('a level whose missions do not fit together', () => {
  const clash = () => ok(setMissionField(city(), at(city(), 'circuit'), 'police', 'hunt'));

  test('stays open and drawn, with the fault named', () => {
    const o = openLevelData(clash(), 'x.json');
    expect(o.errors).toHaveLength(1);
    expect(o.errors[0]).toContain('closed streets and police cannot go together');
    expect(errorTarget(o.errors[0]).mission).toBe(at(city(), 'circuit'));
    expect(o.level?.missions).toHaveLength(city().missions!.length);
    expect(o.bake).not.toBeNull();
  });

  test('a mission that names a missing marker has no gates to draw, and breaks nothing', () => {
    const doc = city();
    const i = at(doc, 'blitz');
    const o = openLevelData(ok(setMissionField(doc, i, 'checkpoints', ['nowhere'])), 'x.json');
    expect(o.errors.join()).toContain('no marker "nowhere"');
    expect(missionGates(o.level!, o.bake!, doc.missions![i].id)).toEqual([]);
  });

  test('a fault outside the missions still leaves the city undrawn', () => {
    const doc = city();
    const [first] = doc.entities!;
    const o = openLevelData({ ...doc, entities: [...doc.entities!, first] }, 'x.json');
    expect(o.errors.join()).toContain('duplicate id');
    expect(o.bake).toBeNull();
  });

  test('an edit the schema does not take is refused, with the reason', () => {
    const doc = city();
    const r = checkedEdit(setMissionField(doc, 0, 'title', ''));
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toStartWith('Not changed: missions.0.title: ');
    expect(checkedEdit(setMissionField(doc, 0, 'title', 'Fine')).ok).toBe(true);
    expect(checkedEdit(setMissionField(doc, at(doc, 'circuit'), 'police', 'hunt')).ok).toBe(true);
  });
});

describe('what a mission is made of', () => {
  test('every mission of the city reads as goals and limits', () => {
    const { level } = openLevelData(city(), 'x.json');
    for (const m of level!.missions) {
      for (const step of missionSteps(m) ?? []) {
        const words = stepWords(step);
        expect(words.goals.length).toBeGreaterThan(0);
        for (const { text } of [...words.goals, ...words.limits]) expect(text).not.toMatch(/undefined|NaN|\[object/);
      }
    }
  });

  test('the panel shows the steps, the faults and the doubts', () => {
    const { level } = openLevelData(city(), 'x.json');
    const html = renderToStaticMarkup(createElement(MissionBlocks, { mission: level!.missions.find((m) => m.id === HOT_CARGO)!, faults: ['a fault'], doubts: ['a doubt'] }));
    for (const text of ['1. Make both drops', '2. Shake off the police', 'Drive through 2 checkpoints in order', 'Lose 3 police cars and stay clear for 10 s', 'a fault', 'a doubt']) expect(html).toContain(text);
  });

  test('a fault says which step it is in', () => {
    expect(missionFault('x.json: missions[17].steps[0]: "wreck" is there twice')).toBe('Step 1: "wreck" is there twice');
    expect(missionFault('x.json: missions[2]: closed streets')).toBe('closed streets');
    expect(missionFault('x.json: missions[2].start: no marker "a"')).toBe('start: no marker "a"');
  });

  test('following a car while the police hunt is allowed, but doubted', () => {
    const doc = city();
    const i = at(doc, 'tail');
    const hunted = ok(setMissionField(doc, i, 'police', 'hunt'));
    const o = openLevelData(hunted, 'x.json');
    expect(o.errors).toEqual([]);
    const doubt = levelWarnings(hunted, o.catalog, o.bake!).filter((w) => w.mission === i);
    expect(doubt.map((w) => w.message)).toEqual([expect.stringContaining('police who hunt will chase the player away')]);
    // None of the missions that ship is doubted.
    for (const id of ['midtown', 'chicago', 'midtown-classic']) {
      const { missions } = openLevelDataOnly(id);
      expect(missions.flatMap((m) => missionSteps(m) ?? []).flatMap(stepDoubts)).toEqual([]);
    }
  });
});

const openLevelDataOnly = (id: string) => {
  const r = parseContent(bundledLevelFile(id)!.data, id, ContentFormat.Level);
  if (!r.ok) throw new Error(r.errors.join());
  return r.value;
};

describe('forms for lists and blocks', () => {
  const steps = missionFields().find((f) => f.key === 'steps')!;
  const step = steps.each as Exclude<typeof steps.each, 'string' | undefined>;
  const goals = step.find((f) => f.key === 'goals')!;

  test('come from the schema', () => {
    expect(steps.least).toBe(2);
    expect(goals.least).toBe(1);
    expect(goals.blocks!.map((b) => b.type)).toEqual(['gates', 'smash', 'stunts', 'lose-police', 'stay-hidden', 'follow']);
    expect(step.find((f) => f.key === 'limits')!.blocks!.map((b) => b.type)).toEqual(['time', 'wreck', 'cargo', 'arrest', 'target-lost', 'target-alarmed']);
    expect(missionFields().find((f) => f.key === 'checkpoints')!.each).toBe('string');
    expect((populationFields().find((f) => f.key === 'rivals')!.each as { key: string }[]).map((f) => f.key)).toEqual(['name', 'prefab', 'speedMs', 'character', 'class']);
  });

  test('every block that can be added is one the schema takes as it is', () => {
    const doc = city();
    const markers = doc.entities!.map((e) => e.id!);
    const choices = (path: string) => missionChoices(path, markers);
    const i = doc.missions!.findIndex((m) => m.id === HOT_CARGO);
    for (const list of [goals, step.find((f) => f.key === 'limits')!]) {
      for (const { type, fields } of list.blocks!) {
        const block = { type, ...Object.fromEntries(fields.filter((f) => !f.optional).map((f) => [f.key, starterValue(f, choices, `steps.${list.key}.`)])) };
        const [first, second] = doc.missions![i].steps!;
        const next = setMissionField(doc, i, 'steps', [{ ...first, [list.key]: [block] }, second]);
        expect({ type, refused: (checkedEdit(next) as { error?: string }).error }).toEqual({ type, refused: undefined });
      }
    }
  });

  test('draw every mission and the whole population', () => {
    const doc = bundledLevelFile('midtown')!.data as LevelDoc;
    const draw = (fields: ReturnType<typeof missionFields>, value: unknown) => renderToStaticMarkup(createElement(SchemaForm, { fields, value: value as Record<string, unknown>, onSet: () => undefined }));
    const html = draw(missionFields(), doc.missions!.find((m) => m.id === HOT_CARGO));
    expect(html).toContain('aria-label="steps[1].goals[0].cops"');
    expect(html).toContain('aria-label="add to steps[0].limits"');
    expect(draw(populationFields(), doc.population)).toContain('aria-label="rivals[0].name"');
  });

  test('names to choose from fit the field', () => {
    expect(missionChoices('steps.goals.checkpoints', ['a'])).toEqual(['a']);
    expect(missionChoices('steps.title', ['a'])).toBeUndefined();
    expect(populationChoices('police.prefab')!.every((id) => !populationChoices('traffic.pool.prefab')!.includes(id))).toBe(true);
    expect(populationChoices('rivals.character')).toContain('steady');
    expect(populationChoices('pedestrians.crowds.pool.prefab')!.length).toBeGreaterThan(3);
  });
});

describe('several steps', () => {
  test('any mission but free roam and circuits can be split, and is valid at once', () => {
    const doc = city();
    doc.missions!.forEach((m, i) => {
      if (m.steps) return;
      const r = checkedEdit(splitIntoSteps(doc, i));
      if (whyOneStep(m)) {
        expect({ id: m.id, ok: r.ok }).toEqual({ id: m.id, ok: false });
        return;
      }
      const next = ok(r);
      expect({ id: m.id, errors: errorsOf(next) }).toEqual({ id: m.id, errors: [] });
      const was = missionSteps(parseLevel(doc).missions[i])![0];
      const now = missionSteps(parseLevel(next).missions[i])!;
      // The first step is what the mission was.
      expect({ ...now[0], id: was.id }).toEqual(was);
      expect(now).toHaveLength(2);
    });
  });
  const parseLevel = (doc: LevelDoc) => {
    const r = parseContent(doc, 'x.json', ContentFormat.Level);
    if (!r.ok) throw new Error(r.errors.join());
    return r.value;
  };

  test('the plan does not put checkpoints beside the steps', () => {
    const doc = city();
    const i = doc.missions!.findIndex((m) => m.id === HOT_CARGO);
    expect(addCheckpoint(doc, i, 'cp-race-east').ok).toBe(false);
    expect(appendRouteCheckpoint(doc, GAME_CONTENT, i, { x: 0, z: 0 }).ok).toBe(false);
  });

  test('another step gets an id nobody has', () => {
    expect(nextStep([{ id: 'step-1' }, { id: 'step-3' }], 'a').id).toBe('step-4');
  });

  test('gates of each step are drawn', () => {
    const doc = city();
    const m = doc.missions!.find((m) => m.id === HOT_CARGO)!;
    const o = openLevelData(doc, 'x.json');
    expect(missionGates(o.level!, o.bake!, m.id).map((g) => g.id)).toEqual(['cp-circuit-south', 'cp-circuit-east']);
    expect(gateMission(doc, 'cp-circuit-east', m.id)).toBe(m.id);
  });
});
