import { Level, LevelEntity } from '@metro/content';

/*
 * The editor's forms read the level schema (zod) to decide which fields a
 * part of the level has and how to edit each: numbers, text, choices from an
 * enum, coordinate tuples, and JSON for anything nested. A new field in the
 * schema shows up in the forms with no editor change.
 */

interface ZDef {
  type: string;
  innerType?: { _zod: { def: ZDef } };
  defaultValue?: unknown;
  entries?: Record<string, string>;
  values?: unknown[];
  items?: Array<{ _zod: { def: ZDef } }>;
  shape?: Record<string, { _zod: { def: ZDef }; description?: string }>;
  options?: Array<{ _zod: { def: ZDef } }>;
  element?: { _zod: { def: ZDef } };
}

export interface FieldSpec {
  key: string;
  /** The innermost type: number, string, enum, boolean, tuple, object, array… */
  type: string;
  optional: boolean;
  defaultValue?: unknown;
  /** Enum choices. */
  choices?: string[];
  /** Tuple item types. */
  items?: string[];
  /** Union member types (e.g. a number or a per-tier record). */
  variants?: string[];
  /** A nested object's own fields. */
  fields?: FieldSpec[];
  description?: string;
}

type Schema = { _zod: { def: ZDef }; description?: string };

/** Strips optional, default and similar wrappers. */
function unwrap(schema: Schema): ZDef {
  let def = schema._zod.def;
  while (def.innerType) def = def.innerType._zod.def;
  return def;
}

/** The fields of a zod object schema, in schema order, minus `skip`. */
export function objectFields(schema: Schema, skip: readonly string[] = []): FieldSpec[] {
  return shapeFields(unwrap(schema).shape ?? {}, skip);
}

function shapeFields(shape: NonNullable<ZDef['shape']>, skip: readonly string[] = []): FieldSpec[] {
  return Object.entries(shape)
      .filter(([key]) => !skip.includes(key))
      .map(([key, schema]) => {
        let def = schema._zod.def;
        let optional = false;
        let defaultValue: unknown;
        while (def.innerType) {
          if (def.type === 'optional') optional = true;
          if (def.type === 'default') {
            optional = true;
            defaultValue = typeof def.defaultValue === 'function' ? (def.defaultValue as () => unknown)() : def.defaultValue;
          }
          def = def.innerType._zod.def;
        }
        return {
          key,
          type: def.type,
          optional,
          defaultValue,
          choices: def.type === 'enum' ? Object.values(def.entries ?? {}) : undefined,
          items: def.type === 'tuple' ? (def.items ?? []).map((i) => i._zod.def.type) : undefined,
          variants: def.type === 'union' ? (def.options ?? []).map((o) => unwrap(o).type) : undefined,
          fields: def.type === 'object' && def.shape ? shapeFields(def.shape) : undefined,
          description: schema.description,
        };
      });
}

/** The fields of the schema variant for this entity's kind, in schema order (`kind` left out). */
export function entityFields(kind: string): FieldSpec[] {
  const options = (LevelEntity as unknown as Schema)._zod.def.options ?? [];
  for (const option of options) {
    const k = option._zod.def.shape?.kind?._zod.def;
    const kinds = k?.type === 'enum' ? Object.values(k.entries ?? {}) : (k?.values ?? []);
    if (kinds.includes(kind)) return objectFields(option, ['kind']);
  }
  return [];
}

const levelShape = () => unwrap(Level as unknown as Schema).shape ?? {};

/** A mission's fields. */
export function missionFields(): FieldSpec[] {
  const missions = unwrap(levelShape().missions);
  return missions.element ? objectFields(missions.element) : [];
}

/** The population's fields (traffic, police, rivals, pedestrians). */
export function populationFields(): FieldSpec[] {
  return objectFields(levelShape().population);
}

/** The level's own top-level fields that the editor's forms cover (not roads, surfaceZones, elevation, entities, missions or population). */
export function levelFields(): FieldSpec[] {
  return objectFields(Level as unknown as Schema, [
    'format',
    'version',
    '$schema',
    'roads',
    'surfaceZones',
    'elevation',
    'entities',
    'missions',
    'population',
  ]);
}
