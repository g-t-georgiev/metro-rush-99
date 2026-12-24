import type { z } from 'zod';

type Fill = (value: unknown) => unknown;
/** Nothing below this schema has a default: the value is taken as it is. */
const AS_IS: Fill = (value) => value;

/** The parts of a zod schema that are read here. */
interface Def {
  type: string;
  shape?: Record<string, z.ZodType>;
  element?: z.ZodType;
  innerType?: z.ZodType;
  keyType?: z.ZodType;
  valueType?: z.ZodType;
  items?: readonly z.ZodType[];
  options?: readonly z.ZodType[];
  values?: readonly unknown[];
  entries?: Readonly<Record<string, unknown>>;
  defaultValue?: unknown;
}
const defOf = (schema: z.ZodType): Def => (schema as unknown as { _zod: { def: Def } })._zod.def;

const fills = new WeakMap<z.ZodType, Fill>();

function fillOf(schema: z.ZodType): Fill {
  let fill = fills.get(schema);
  if (!fill) fills.set(schema, (fill = compile(schema)));
  return fill;
}

function compile(schema: z.ZodType): Fill {
  const def = defOf(schema);
  switch (def.type) {
    case 'string':
    case 'number':
    case 'boolean':
    case 'literal':
    case 'enum':
      return AS_IS;
    case 'optional': {
      const inner = fillOf(def.innerType!);
      return inner === AS_IS ? AS_IS : (v) => (v === undefined ? undefined : inner(v));
    }
    case 'default': {
      const inner = fillOf(def.innerType!);
      // `defaultValue` is a getter that hands out a fresh copy; zod takes it as it is.
      return (v) => (v === undefined ? def.defaultValue : inner(v));
    }
    case 'array': {
      const element = fillOf(def.element!);
      return element === AS_IS ? AS_IS : (v) => (v as unknown[]).map(element);
    }
    case 'tuple':
      if (def.items!.every((item) => fillOf(item) === AS_IS)) return AS_IS;
      break;
    case 'object':
      return objectFill(def.shape!);
    case 'union':
      if (def.options!.every((option) => fillOf(option) === AS_IS)) return AS_IS;
      return unionFill(def.options!) ?? ((v) => schema.parse(v));
    case 'record': {
      if (defOf(def.keyType!).type !== 'string') break;
      const value = fillOf(def.valueType!);
      return value === AS_IS ? AS_IS : (v) => Object.fromEntries(Object.entries(v as object).map(([k, x]) => [k, value(x)]));
    }
  }
  // Anything rarer goes the full way.
  return (v) => schema.parse(v);
}

/** Fields in the schema's order, as zod gives them: `levelVersion` reads the text. */
function objectFill(shape: Record<string, z.ZodType>): Fill {
  const fields = Object.entries(shape).map(([key, schema]) => ({ key, fill: fillOf(schema) }));
  return (v) => {
    const from = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const { key, fill } of fields) {
      const value = fill(from[key]);
      if (value !== undefined || key in from) out[key] = value;
    }
    return out;
  };
}

/**
 * One of several kinds of object, as the first one whose fixed words (`kind`)
 * and field names fit, or null for any other union.
 */
function unionFill(options: readonly z.ZodType[]): Fill | null {
  const objects = options.flatMap((o): readonly z.ZodType[] => (defOf(o).type === 'union' ? defOf(o).options! : [o]));
  if (objects.some((o) => defOf(o).type !== 'object')) return null;
  const kinds = objects.map((o) => {
    const fields = Object.entries(defOf(o).shape!).map(([key, field]) => ({ key, ...wordsOf(field) }));
    return {
      fill: fillOf(o),
      known: new Set(fields.map((f) => f.key)),
      worded: fields.flatMap(({ key, words }) => (words ? [{ key, words }] : [])),
      needed: fields.filter((f) => f.needed).map((f) => f.key),
    };
  });
  return (v) => {
    const from = v as Record<string, unknown>;
    const kind = kinds.find(
      (k) => k.worded.every(({ key, words }) => words.has(from[key])) && k.needed.every((key) => key in from) && Object.keys(from).every((key) => k.known.has(key)),
    );
    return kind!.fill(v);
  };
}

/** The words a field that must be there can hold, if it is one of a few. */
function wordsOf(field: z.ZodType): { needed: boolean; words: ReadonlySet<unknown> | null } {
  const def = defOf(field);
  if (def.type === 'optional' || def.type === 'default') return { needed: false, words: null };
  if (def.type === 'literal') return { needed: true, words: new Set(def.values) };
  if (def.type === 'enum') return { needed: true, words: new Set(Object.values(def.entries!)) };
  return { needed: true, words: null };
}

/**
 * What `schema.parse(value)` gives for a value already known to be valid, many
 * times quicker: only the defaults are filled in, nothing is checked. Never
 * for anything that was not checked when it was built.
 */
export function fillDefaults<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  return fillOf(schema)(value) as z.output<S>;
}
