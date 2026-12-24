import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildCatalog,
  buildJsonSchemas,
  ContentFormat,
  CONTENT_FORMATS,
  ENTITY_KINDS,
  formatPath,
  parseContent,
  parseContentText,
  schemaFileName,
} from '@metro/content';
import { KIND_REGISTRY } from '../src/game/content/kindRegistry';
import { CONTENT_FILES } from '@metro/sim/game/content/contentFiles.generated';
import { listContentJson, renderContentIndex } from '../scripts/gen-content';

const CONTENT_DIR = path.resolve(import.meta.dir, '../content');

function listJson(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'schema' ? [] : listJson(full);
    return entry.name.endsWith('.json') ? [full] : [];
  });
}

const vehicle = {
  format: 'metro-rush/vehicle',
  version: 1,
  id: 'kestrel_gt',
  name: 'Kestrel GT',
  class: 'sport',
  physics: {
    drivetrain: 'RWD',
    mass: 1420,
    durability: 1.15,
    engineForce: 18600,
    reverseForce: 10400,
    brakeForce: 24500,
    topSpeedMs: 52,
    maxSteerRad: 0.56,
    lateralGrip: 11.8,
    driftGrip: 3.4,
  },
  dimensions: {
    halfWidth: 0.92,
    halfHeight: 0.42,
    halfLength: 2.15,
    wheelRadius: 0.36,
    wheelWidth: 0.3,
    wheelTrackX: 0.84,
    wheelBaseFrontZ: -1.32,
    wheelBaseRearZ: 1.3,
  },
  suspension: { restLength: 0.42, springStiffness: 40000, damperStiffness: 4800 },
  visual: { bodyStyle: 'coupe', primary: '#d93a2b', accent: '#f8fafc' },
  audio: { engine: 'engine.v8-low', horn: 'horn.dual-tone' },
};

function level(overrides: Record<string, unknown> = {}) {
  return {
    format: 'metro-rush/level',
    version: 1,
    id: 'test-town',
    name: 'Test Town',
    theme: 'metro-1999',
    bounds: { halfExtent: 120 },
    roads: { grid: { avenuesX: [-60, 0, 60], streetsZ: [-60, 0, 60] } },
    entities: [
      { kind: 'building', prefab: 'limestone_tower', at: [-30, 0, -30], size: [30, 40, 30] },
      { kind: 'marker', id: 'spawn-west', at: [-60, 0, 0], yawRad: 1.57 },
      { kind: 'marker', id: 'cp-east', at: [60, 0, 0], radius: 14, label: 'East Gate' },
      { kind: 'zone', id: 'park-crowd', zone: 'pedestrian-crowd', rect: [-20, -20, 20, 20] },
    ],
    population: {
      traffic: { count: 6, pool: [{ prefab: 'buggy98', weight: 2 }, { prefab: 'metro_bus' }] },
      pedestrians: { count: 4, pool: [{ prefab: 'commuter' }] },
    },
    missions: [
      {
        id: 'blitz-east',
        title: 'East Gate Blitz',
        kind: 'blitz',
        start: 'spawn-west',
        checkpoints: ['cp-east'],
        timeLimitSec: { amateur: 40, professional: 30 },
      },
    ],
    ...overrides,
  };
}

describe('content schemas', () => {
  test('a valid vehicle parses with its fields intact', () => {
    const result = parseContent(vehicle, 'catalog/vehicles/kestrel_gt.json', ContentFormat.Vehicle);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.physics.topSpeedMs).toBe(52);
  });

  test('unknown fields and bad enum values are reported with their path', () => {
    const bad = { ...vehicle, visual: { ...vehicle.visual, bodyStyle: 'spaceship' }, colour: '#fff' };
    const result = parseContent(bad, 'cars/x.json');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.startsWith('cars/x.json: visual.bodyStyle:'))).toBe(true);
      expect(result.errors.some((e) => e.includes('colour'))).toBe(true);
    }
  });

  test('a level fills defaults and resolves marker references', () => {
    const result = parseContent(level(), 'levels/test-town/level.json', ContentFormat.Level);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.seed).toBe(1);
      expect(result.value.population.traffic?.pool[1].weight).toBe(1);
      expect(result.value.entities[0]).toMatchObject({ kind: 'building', yawRad: 0 });
    }
  });

  test('a mission naming a missing marker fails with the mission path', () => {
    const broken = level({
      missions: [{ id: 'm', title: 'M', kind: 'checkpoint', start: 'spawn-west', checkpoints: ['cp-east', 'cp-nowhere'] }],
    });
    const result = parseContent(broken, 'level.json');
    expect(result).toEqual({ ok: false, errors: ['level.json: missions[0].checkpoints[1]: no marker "cp-nowhere"'] });
  });

  test('duplicate entity ids and incomplete circuit missions are caught', () => {
    const broken = level({
      entities: [
        { kind: 'marker', id: 'a', at: [0, 0, 0] },
        { kind: 'marker', id: 'a', at: [1, 0, 0] },
      ],
      missions: [{ id: 'loop', title: 'Loop', kind: 'circuit', start: 'a', checkpoints: ['a'] }],
    });
    const result = parseContent(broken, 'level.json');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toContain('level.json: entities[1].id: duplicate id "a" (first used at entities[0])');
      expect(result.errors).toContain('level.json: missions[0].laps: circuit missions need "laps"');
    }
  });

  test('a sound definition cannot drive a voice it does not have', () => {
    const sound = {
      format: 'metro-rush/sound',
      version: 1,
      id: 'engine.test',
      bus: 'engines',
      loop: true,
      voices: [{ source: { type: 'oscillator', wave: 'sawtooth', freqHz: 55 } }],
      params: { rpm: { range: [0, 1], drives: [{ target: 'voices[1].source.freqHz', map: [55, 220] }] } },
    };
    const result = parseContent(sound, 'sounds/engine.json');
    expect(result).toEqual({
      ok: false,
      errors: ['sounds/engine.json: params.rpm.drives[0].target: voice 1 does not exist (sound has 1)'],
    });
  });

  test('format mismatches, unknown formats and bad JSON are rejected up front', () => {
    expect(parseContent(vehicle, 'a.json', ContentFormat.Level)).toEqual({
      ok: false,
      errors: ['a.json: format: expected "metro-rush/level", found "metro-rush/vehicle"'],
    });
    expect(parseContent({ format: 'nope' }, 'b.json').ok).toBe(false);
    const syntax = parseContentText('{ "format": ', 'c.json');
    expect(syntax.ok).toBe(false);
    if (!syntax.ok) expect(syntax.errors[0]).toStartWith('c.json: (root): invalid JSON');
  });

  test('paths print the way an editor shows them', () => {
    expect(formatPath(['missions', 0, 'checkpoints', 2])).toBe('missions[0].checkpoints[2]');
    expect(formatPath([])).toBe('(root)');
  });
});

/** A text file as committed, whatever line endings git checked it out with. */
const readText = (file: string) => fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

describe('content folder', () => {
  test('every JSON file under content/ validates, with extends resolved', () => {
    const files = listJson(CONTENT_DIR).map((file) => ({
      source: path.relative(CONTENT_DIR, file).split(path.sep).join('/'),
      data: JSON.parse(fs.readFileSync(file, 'utf8')) as unknown,
    }));
    expect(buildCatalog(files).errors).toEqual([]);
  });

  test('files taken as checked come out just as from the full check', () => {
    const quick = buildCatalog(CONTENT_FILES, true);
    const full = buildCatalog(CONTENT_FILES);
    expect(quick.errors).toEqual([]);
    for (const format of CONTENT_FORMATS) {
      expect(full.catalog.all(format).length).toBeGreaterThan(0);
      // As text: `levelVersion` compares a level here with the server's, field order included.
      expect(quick.catalog.all(format).map((v) => JSON.stringify(v))).toEqual(full.catalog.all(format).map((v) => JSON.stringify(v)));
    }
  });

  test('generated JSON Schema files are up to date', () => {
    const schemas = buildJsonSchemas();
    expect(Object.keys(schemas).sort()).toEqual(CONTENT_FORMATS.map(schemaFileName).sort());
    for (const [file, doc] of Object.entries(schemas)) {
      const onDisk = readText(path.join(CONTENT_DIR, 'schema', file));
      expect(onDisk).toBe(`${JSON.stringify(doc, null, 2)}\n`);
    }
  });

  test('the bundled content index lists every file (run bun run content:build if not)', () => {
    const files = listContentJson(CONTENT_DIR);
    expect(CONTENT_FILES.map((f) => f.source)).toEqual(files);
    const onDisk = readText(path.resolve(import.meta.dir, '../packages/sim/src/game/content/contentFiles.generated.ts'));
    expect(onDisk).toBe(renderContentIndex(files));
  });
});

describe('catalog building', () => {
  const base = { ...vehicle, id: 'sedan_base', audio: undefined };

  test('extends deep-merges the parent and validates the result', () => {
    const child = { format: 'metro-rush/vehicle', version: 1, id: 'taxi', extends: 'sedan_base', name: 'Taxi', visual: { primary: '#f5c518' } };
    const { catalog, errors } = buildCatalog([
      { source: 'a.json', data: base },
      { source: 'b.json', data: child },
    ]);
    expect(errors).toEqual([]);
    const taxi = catalog.get(ContentFormat.Vehicle, 'taxi');
    expect(taxi?.visual).toEqual({ bodyStyle: 'coupe', primary: '#f5c518', accent: '#f8fafc' });
    expect(taxi?.physics.mass).toBe(1420);
    expect(catalog.all(ContentFormat.Vehicle).map((v) => v.id)).toEqual(['sedan_base', 'taxi']);
  });

  test('missing parents, cycles and duplicate ids are reported', () => {
    const a = { format: 'metro-rush/vehicle', version: 1, id: 'a', extends: 'b' };
    const b = { format: 'metro-rush/vehicle', version: 1, id: 'b', extends: 'a' };
    const orphan = { format: 'metro-rush/vehicle', version: 1, id: 'orphan', extends: 'ghost' };
    const { catalog, errors } = buildCatalog([
      { source: 'a.json', data: a },
      { source: 'b.json', data: b },
      { source: 'orphan.json', data: orphan },
      { source: 'base.json', data: base },
      { source: 'dupe.json', data: base },
    ]);
    expect(errors).toContain('orphan.json: extends: no metro-rush/vehicle with id "ghost"');
    expect(errors).toContain('dupe.json: id: "sedan_base" is already defined in base.json');
    expect(errors.some((e) => e.includes('extends: cycle through'))).toBe(true);
    expect(catalog.all(ContentFormat.Vehicle).map((v) => v.id)).toEqual(['sedan_base']);
  });
});

describe('kind registry', () => {
  test('every entity kind has an entry, and spawned kinds list their components', () => {
    expect(Object.keys(KIND_REGISTRY).sort()).toEqual([...ENTITY_KINDS].sort());
    for (const spec of Object.values(KIND_REGISTRY)) {
      if (spec.stage === 'spawn') expect(spec.components.length).toBeGreaterThan(0);
      else expect(spec.components.length).toBe(0);
    }
  });
});
