import { ContentCatalog, ContentFormat, LevelEntity } from '@metro/content';
import { useEffect, useState } from 'react';
import type { LevelDoc } from './levelEdits';

type EntityDoc = NonNullable<LevelDoc['entities']>[number];

/*
 * The inspector reads the level schema (zod) to decide which fields an
 * entity has and how to edit each: numbers, text, choices from an enum,
 * coordinate tuples, and JSON for anything nested. A new field in the schema
 * shows up here with no editor change.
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
  description?: string;
}

/** The fields of the schema variant for this entity's kind, in schema order (`kind` left out). */
export function entityFields(kind: string): FieldSpec[] {
  const options = (LevelEntity as unknown as { _zod: { def: ZDef } })._zod.def.options ?? [];
  for (const option of options) {
    const shape = option._zod.def.shape ?? {};
    const k = shape.kind?._zod.def;
    const kinds = k?.type === 'enum' ? Object.values(k.entries ?? {}) : (k?.values ?? []);
    if (!kinds.includes(kind)) continue;
    return Object.entries(shape)
      .filter(([key]) => key !== 'kind')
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
          description: schema.description,
        };
      });
  }
  return [];
}

const TUPLE_LABELS: Record<string, string[]> = {
  at3: ['x', 'y', 'z'],
  at2: ['x', 'z'],
  size3: ['w', 'h', 'd'],
  rect4: ['min x', 'min z', 'max x', 'max z'],
};

/** A value to start an optional field with when the user adds it. */
function starterValue(f: FieldSpec, entity: EntityDoc, catalog: ContentCatalog): unknown {
  if (f.defaultValue !== undefined) return structuredClone(f.defaultValue);
  if (f.key === 'size' && 'prefab' in entity) {
    const size = catalog.get(ContentFormat.Structure, entity.prefab)?.size;
    if (size) return [...size];
  }
  switch (f.type) {
    case 'number':
      return 0;
    case 'string':
      return f.key === 'id' ? entity.kind : '';
    case 'boolean':
      return false;
    case 'enum':
      return f.choices?.[0];
    case 'tuple':
      return (f.items ?? []).map(() => 0);
    case 'array':
      return [];
    default:
      return {};
  }
}

const inputClass = 'w-full min-w-0 bg-slate-950 border border-slate-700 px-1.5 py-1 text-xs font-mono text-slate-100';

/** A number box that commits on Enter or blur, so typing makes one undo step. */
function NumberInput({ value, onCommit, label, step }: { value: number; onCommit: (v: number) => void; label: string; step?: number }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const v = Number(text);
    if (text.trim() !== '' && Number.isFinite(v) && v !== value) onCommit(v);
    else setText(String(value));
  };
  return (
    <input
      aria-label={label}
      type="number"
      step={step ?? 'any'}
      className={inputClass}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

function TextInput({ value, onCommit, label }: { value: string; onCommit: (v: string) => void; label: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input
      aria-label={label}
      className={inputClass}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text !== value && onCommit(text)}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

function JsonInput({ value, onCommit, label }: { value: unknown; onCommit: (v: unknown) => void; label: string }) {
  const pretty = JSON.stringify(value, null, 1);
  const [text, setText] = useState(pretty);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    setText(pretty);
    setBad(false);
  }, [pretty]);
  return (
    <textarea
      aria-label={label}
      className={`${inputClass} min-h-16 ${bad ? 'border-rose-500' : ''}`}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        try {
          const v = JSON.parse(text);
          setBad(false);
          if (JSON.stringify(v) !== JSON.stringify(value)) onCommit(v);
        } catch {
          setBad(true);
        }
      }}
    />
  );
}

export interface InspectorProps {
  entity: EntityDoc;
  index: number;
  catalog: ContentCatalog;
  /** Problems the validation found in this entity. */
  errors: string[];
  onSet: (key: string, value: unknown) => void;
  onDelete: () => void;
  onDuplicate: () => void;
}

export function Inspector({ entity, index, catalog, errors, onSet, onDelete, onDuplicate }: InspectorProps) {
  const fields = entityFields(entity.kind);
  const record = entity as Record<string, unknown>;
  const prefabs =
    'prefab' in entity
      ? catalog
          .all(ContentFormat.Structure)
          .filter((s) => s.kind === entity.kind)
          .map((s) => s.id)
          .sort()
      : [];

  const editor = (f: FieldSpec, value: unknown) => {
    const label = f.key;
    if (f.key === 'prefab') {
      return (
        <select aria-label={label} className={inputClass} value={String(value)} onChange={(e) => onSet(f.key, e.target.value)}>
          {!prefabs.includes(String(value)) && <option value={String(value)}>{String(value)}</option>}
          {prefabs.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      );
    }
    if (f.key === 'yawRad' && typeof value === 'number') {
      return (
        <NumberInput
          label="yaw in degrees"
          value={Math.round((value * 180) / Math.PI * 100) / 100}
          onCommit={(deg) => onSet(f.key, Math.round(((deg * Math.PI) / 180) * 10000) / 10000)}
        />
      );
    }
    switch (f.type) {
      case 'number':
        return <NumberInput label={label} value={Number(value)} onCommit={(v) => onSet(f.key, v)} />;
      case 'string':
        return <TextInput label={label} value={String(value)} onCommit={(v) => onSet(f.key, v)} />;
      case 'boolean':
        return <input aria-label={label} type="checkbox" checked={!!value} onChange={(e) => onSet(f.key, e.target.checked)} />;
      case 'enum':
        return (
          <select aria-label={label} className={inputClass} value={String(value)} onChange={(e) => onSet(f.key, e.target.value)}>
            {f.choices?.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        );
      case 'tuple':
        if (Array.isArray(value) && f.items?.every((t) => t === 'number')) {
          const names = TUPLE_LABELS[`${f.key === 'rect' ? 'rect' : f.key}${value.length}`] ?? value.map((_, i) => String(i));
          return (
            <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${value.length}, minmax(0, 1fr))` }}>
              {value.map((v, i) => (
                <NumberInput
                  key={i}
                  label={`${f.key} ${names[i]}`}
                  value={Number(v)}
                  onCommit={(n) => onSet(f.key, value.map((old, j) => (j === i ? n : old)))}
                />
              ))}
            </div>
          );
        }
        return <JsonInput label={label} value={value} onCommit={(v) => onSet(f.key, v)} />;
      default:
        return <JsonInput label={label} value={value} onCommit={(v) => onSet(f.key, v)} />;
    }
  };

  return (
    <div className="space-y-2" data-testid="inspector">
      <div className="flex items-center gap-2">
        <span className="text-xs uppercase tracking-wide text-slate-400">{entity.kind}</span>
        <span className="text-xs text-slate-500 font-mono">entities[{index}]</span>
        <span className="ml-auto flex gap-1">
          <button type="button" onClick={onDuplicate} className="text-xs px-2 py-0.5 border border-slate-700 hover:border-amber-400" title="Duplicate (Ctrl+D)">
            Duplicate
          </button>
          <button type="button" onClick={onDelete} className="text-xs px-2 py-0.5 border border-rose-800 text-rose-300 hover:border-rose-400" title="Delete (Del)">
            Delete
          </button>
        </span>
      </div>
      {errors.length > 0 && (
        <ul className="space-y-1">
          {errors.map((e, i) => (
            <li key={i} className="font-mono text-[11px] text-rose-300 break-words">
              {e}
            </li>
          ))}
        </ul>
      )}
      <div className="grid grid-cols-[5.5rem_1fr_auto] gap-x-2 gap-y-1.5 items-center">
        {fields.map((f) => {
          const value = record[f.key];
          const present = value !== undefined;
          return (
            <div key={f.key} className="contents">
              <label className="text-xs text-slate-400 truncate" title={f.description ?? f.key}>
                {f.key === 'yawRad' ? 'yaw °' : f.key}
              </label>
              {present ? (
                editor(f, value)
              ) : (
                <button
                  type="button"
                  className="text-left text-xs text-slate-500 hover:text-amber-300"
                  onClick={() => onSet(f.key, starterValue(f, entity, catalog))}
                >
                  {f.defaultValue !== undefined ? `default ${JSON.stringify(f.defaultValue)} · set` : '+ add'}
                </button>
              )}
              {present && f.optional ? (
                <button type="button" aria-label={`remove ${f.key}`} title="Remove" className="text-slate-500 hover:text-rose-300 text-xs px-1" onClick={() => onSet(f.key, undefined)}>
                  ×
                </button>
              ) : (
                <span />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
