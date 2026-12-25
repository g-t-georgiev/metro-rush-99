import { ContentFormat, VehicleRole } from './kinds';
import { fillDefaults } from './fillDefaults';
import { AnyContent, CONTENT_SCHEMAS, ContentOf, formatPath, parseContent } from './validate';

/** One content file as loaded from disk or a bundle, before validation. */
export interface ContentFile {
  /** Path relative to `content/`, used in error messages. */
  source: string;
  data: unknown;
}

type Raw = Record<string, unknown>;

function isPlainObject(value: unknown): value is Raw {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Deep-merges `child` over `parent`: nested objects merge key by key, while
 * arrays and plain values in the child replace the parent's.
 */
export function mergeContent(parent: Raw, child: Raw): Raw {
  const out: Raw = { ...parent };
  for (const [key, value] of Object.entries(child)) {
    const base = out[key];
    out[key] = isPlainObject(base) && isPlainObject(value) ? mergeContent(base, value) : value;
  }
  return out;
}

/** Validated content grouped by format, each keyed by id. */
export class ContentCatalog {
  private readonly byFormat = new Map<ContentFormat, Map<string, unknown>>();
  private readonly sources = new Map<string, string>();

  public add<F extends ContentFormat>(format: F, id: string, value: ContentOf<F>, source = `${format}#${id}`): void {
    let table = this.byFormat.get(format);
    if (!table) {
      table = new Map();
      this.byFormat.set(format, table);
    }
    table.set(id, value);
    this.sources.set(`${format}#${id}`, source);
  }

  /** Takes an entry out (a level pack the player removed); true when there was one. */
  public remove(format: ContentFormat, id: string): boolean {
    this.sources.delete(`${format}#${id}`);
    return this.byFormat.get(format)?.delete(id) ?? false;
  }

  /** The file an entry came from, for error messages. */
  public sourceOf(format: ContentFormat, id: string): string {
    return this.sources.get(`${format}#${id}`) ?? `${format}#${id}`;
  }

  public get<F extends ContentFormat>(format: F, id: string): ContentOf<F> | undefined {
    return this.byFormat.get(format)?.get(id) as ContentOf<F> | undefined;
  }

  /** Every entry of a format, in id order. */
  public all<F extends ContentFormat>(format: F): ContentOf<F>[] {
    const table = this.byFormat.get(format);
    if (!table) return [];
    return [...table.keys()].sort().map((id) => table.get(id) as ContentOf<F>);
  }
}

export interface CatalogResult {
  catalog: ContentCatalog;
  errors: string[];
}

/**
 * Builds a catalog from raw files: resolves `extends` (same format, single
 * parent, merged with `mergeContent`), then validates each merged entry.
 * Invalid files are left out and reported; valid ones are still returned.
 *
 * `checked` files are the bundled ones, which the tests hold valid: they only
 * get their defaults (`fillDefaults`). Anything from outside the build (level
 * packs, play-tests, the editor) is always checked in full.
 */
export function buildCatalog(files: readonly ContentFile[], checked = false): CatalogResult {
  const errors: string[] = [];
  const raws = new Map<string, { source: string; data: Raw }>();
  const keyOf = (format: unknown, id: unknown) => `${String(format)}#${String(id)}`;

  for (const file of files) {
    if (!isPlainObject(file.data)) {
      errors.push(`${file.source}: (root): expected a JSON object`);
      continue;
    }
    const key = keyOf(file.data.format, file.data.id);
    const existing = raws.get(key);
    if (existing) {
      errors.push(`${file.source}: id: "${String(file.data.id)}" is already defined in ${existing.source}`);
      continue;
    }
    raws.set(key, { source: file.source, data: file.data });
  }

  const resolved = new Map<string, Raw | null>();
  const resolve = (key: string, chain: string[]): Raw | null => {
    if (resolved.has(key)) return resolved.get(key) ?? null;
    const entry = raws.get(key)!;
    const parentId = entry.data.extends;
    if (parentId === undefined) {
      resolved.set(key, entry.data);
      return entry.data;
    }
    const parentKey = keyOf(entry.data.format, parentId);
    if (chain.includes(parentKey)) {
      errors.push(`${entry.source}: extends: cycle through "${String(parentId)}"`);
      resolved.set(key, null);
      return null;
    }
    if (!raws.has(parentKey)) {
      errors.push(`${entry.source}: extends: no ${String(entry.data.format)} with id "${String(parentId)}"`);
      resolved.set(key, null);
      return null;
    }
    const parent = resolve(parentKey, [...chain, key]);
    if (!parent) {
      resolved.set(key, null);
      return null;
    }
    const { $schema: _schema, ...inheritable } = parent;
    const merged = mergeContent(inheritable, entry.data);
    resolved.set(key, merged);
    return merged;
  };

  const catalog = new ContentCatalog();
  for (const [key, entry] of raws) {
    const merged = resolve(key, [key]);
    if (!merged) continue;
    if (checked) {
      const value = fillDefaults(CONTENT_SCHEMAS[merged.format as ContentFormat], merged) as AnyContent;
      catalog.add(value.format, value.id, value as never, entry.source);
      continue;
    }
    const result = parseContent(merged, entry.source);
    if (!result.ok) {
      errors.push(...result.errors);
      continue;
    }
    const value = result.value;
    catalog.add(value.format, value.id, value as never, entry.source);
  }
  if (!checked) errors.push(...checkCatalogReferences(catalog));
  return { catalog, errors };
}

/**
 * Checks references between files: every structure a level places and every
 * prefab its population names exists, with the right format and kind, and,
 * for cars, the role it is used in; and every sound a theme maps a cue to exists.
 */
export function checkCatalogReferences(catalog: ContentCatalog): string[] {
  const errors: string[] = [];
  for (const level of catalog.all(ContentFormat.Level)) {
    const source = catalog.sourceOf(ContentFormat.Level, level.id);
    const vehicle = (path: (string | number)[], id: string, role: VehicleRole) => {
      const car = catalog.get(ContentFormat.Vehicle, id);
      if (!car) errors.push(`${source}: ${formatPath(path)}: no vehicle "${id}"`);
      else if (!car.roles.includes(role)) {
        errors.push(`${source}: ${formatPath(path)}: vehicle "${id}" lacks the "${role}" role (has ${car.roles.join(', ')})`);
      }
    };
    const pop = level.population;
    pop.traffic?.pool.forEach((e, i) => vehicle(['population', 'traffic', 'pool', i, 'prefab'], e.prefab, 'traffic'));
    if (pop.police) vehicle(['population', 'police', 'prefab'], pop.police.prefab, 'police');
    pop.rivals?.forEach((r, i) => {
      vehicle(['population', 'rivals', i, 'prefab'], r.prefab, 'rival');
      if (r.character && !catalog.get(ContentFormat.RacerCharacter, r.character)) {
        errors.push(`${source}: ${formatPath(['population', 'rivals', i, 'character'])}: no character "${r.character}"`);
      }
      const car = catalog.get(ContentFormat.Vehicle, r.prefab);
      if (car && r.class && car.class !== r.class) {
        errors.push(`${source}: ${formatPath(['population', 'rivals', i, 'class'])}: "${r.prefab}" is a ${car.class ?? 'classless'} car, not ${r.class}`);
      }
    });
    level.missions.forEach((m, i) => {
      if (m.tail) vehicle(['missions', i, 'tail', 'prefab'], m.tail.prefab, 'traffic');
      m.steps?.forEach((step, j) => {
        for (const g of step.goals) if (g.type === 'follow') vehicle(['missions', i, 'steps', j, 'goals'], g.prefab, 'traffic');
      });
      if (!m.carClass) return;
      if (!m.rivals && !m.steps?.some((step) => step.scene?.rivals)) return;
      if (!pop.rivals?.some((r) => r.class === m.carClass)) {
        errors.push(`${source}: ${formatPath(['missions', i, 'carClass'])}: no ${m.carClass} rivals in the population to race`);
      }
    });
    level.entities.forEach((entity, i) => {
      if (!('prefab' in entity)) return;
      const prefab = catalog.get(ContentFormat.Structure, entity.prefab);
      const path = formatPath(['entities', i, 'prefab']);
      if (!prefab) errors.push(`${source}: ${path}: no structure "${entity.prefab}"`);
      else if (prefab.kind !== entity.kind) {
        errors.push(`${source}: ${path}: structure "${entity.prefab}" is a ${prefab.kind}, placed as a ${entity.kind}`);
      }
    });
    pop.pedestrians?.pool.forEach((e, i) => {
      if (!catalog.get(ContentFormat.Pedestrian, e.prefab)) {
        errors.push(`${source}: ${formatPath(['population', 'pedestrians', 'pool', i, 'prefab'])}: no pedestrian "${e.prefab}"`);
      }
    });
    pop.pedestrians?.crowds.forEach((c, ci) =>
      c.pool?.forEach((e, i) => {
        if (!catalog.get(ContentFormat.Pedestrian, e.prefab)) {
          errors.push(`${source}: ${formatPath(['population', 'pedestrians', 'crowds', ci, 'pool', i, 'prefab'])}: no pedestrian "${e.prefab}"`);
        }
      }),
    );
  }
  for (const theme of catalog.all(ContentFormat.Theme)) {
    const source = catalog.sourceOf(ContentFormat.Theme, theme.id);
    for (const [cue, id] of Object.entries(theme.sounds)) {
      if (!catalog.get(ContentFormat.Sound, id)) errors.push(`${source}: ${formatPath(['sounds', cue])}: no sound "${id}"`);
    }
  }
  for (const { id, voice } of catalog.all(ContentFormat.Pedestrian)) {
    if (voice && !catalog.get(ContentFormat.Sound, voice)) errors.push(`${catalog.sourceOf(ContentFormat.Pedestrian, id)}: voice: no sound "${voice}"`);
  }
  for (const vehicle of catalog.all(ContentFormat.Vehicle)) {
    const source = catalog.sourceOf(ContentFormat.Vehicle, vehicle.id);
    const profile = vehicle.ai?.trafficProfile;
    if (profile && !catalog.get(ContentFormat.TrafficProfile, profile)) errors.push(`${source}: ai.trafficProfile: no traffic profile "${profile}"`);
    if (vehicle.roles.includes('player') && !vehicle.class) errors.push(`${source}: class: a player car needs a class`);
    const { roles } = vehicle;
    // Someone who rams a car with a light bar expects a cop in it.
    if (roles.includes('police') && (roles.includes('traffic') || roles.includes('rival'))) {
      errors.push(`${source}: roles: a police car cannot be a traffic or rival car too`);
    }
    for (const [slot, id] of Object.entries(vehicle.audio ?? {})) {
      if (id && !catalog.get(ContentFormat.Sound, id)) errors.push(`${source}: ${formatPath(['audio', slot])}: no sound "${id}"`);
    }
  }
  return errors;
}
