import { useEffect, useState } from 'react';
import type { FieldSpec } from './schemaFields';

const TUPLE_LABELS: Record<string, string[]> = {
  at3: ['x', 'y', 'z'],
  step3: ['x', 'y', 'z'],
  at2: ['x', 'z'],
  size3: ['w', 'h', 'd'],
  rect4: ['min x', 'min z', 'max x', 'max z'],
  map2: ['from', 'to'],
  range2: ['min', 'max'],
};

/** A value to start an optional field with when the user adds it. */
export function starterValue(f: FieldSpec): unknown {
  if (f.defaultValue !== undefined) return structuredClone(f.defaultValue);
  switch (f.type) {
    case 'number':
      return 0;
    case 'string':
      return '';
    case 'boolean':
      return false;
    case 'enum':
      return f.choices?.[0];
    case 'tuple':
      return (f.items ?? []).map(() => 0);
    case 'array':
      return [];
    case 'object':
      return Object.fromEntries((f.fields ?? []).filter((c) => !c.optional).map((c) => [c.key, starterValue(c)]));
    case 'union':
      return f.variants?.includes('number') ? 0 : {};
    default:
      return {};
  }
}

export const inputClass = 'w-full min-w-0 bg-slate-950 border border-slate-700 px-1.5 py-1 text-xs font-mono text-slate-100';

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

export interface SchemaFormProps {
  fields: FieldSpec[];
  value: Record<string, unknown>;
  onSet: (key: string, value: unknown) => void;
  /** Fixed choices for a text field (a prefab id, a marker id), by dotted path (`police.prefab`). */
  choicesFor?: (path: string) => string[] | undefined;
  /** The value an optional field starts with when added; falls back to its default or an empty value. */
  starter?: (f: FieldSpec) => unknown;
  /** Prefix for input labels, so two forms on a page stay distinct. */
  labelPrefix?: string;
  /** Dotted path of this form inside its parent form. */
  path?: string;
}

/** A form for one object of the level, built from its schema fields. */
export function SchemaForm({ fields, value: record, onSet, choicesFor, starter, labelPrefix = '', path = '' }: SchemaFormProps) {
  const editor = (f: FieldSpec, value: unknown) => {
    const label = `${labelPrefix}${f.key}`;
    const choices = choicesFor?.(`${path}${f.key}`);
    if (f.type === 'object' && f.fields && value && typeof value === 'object' && !Array.isArray(value)) {
      const obj = value as Record<string, unknown>;
      return (
        <div className="border-l border-slate-700 pl-3 ml-1">
          <SchemaForm
            fields={f.fields}
            value={obj}
            choicesFor={choicesFor}
            labelPrefix={`${label}.`}
            path={`${path}${f.key}.`}
            onSet={(k, v) => {
              const next = { ...obj };
              if (v === undefined) delete next[k];
              else next[k] = v;
              onSet(f.key, next);
            }}
          />
        </div>
      );
    }
    if (choices) {
      return (
        <select aria-label={label} className={inputClass} value={String(value)} onChange={(e) => onSet(f.key, e.target.value)}>
          {!choices.includes(String(value)) && <option value={String(value)}>{String(value)}</option>}
          {choices.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      );
    }
    if (f.key === 'yawRad' && typeof value === 'number') {
      return (
        <NumberInput
          label={`${labelPrefix}yaw in degrees`}
          value={Math.round(((value * 180) / Math.PI) * 100) / 100}
          onCommit={(deg) => onSet(f.key, Math.round(((deg * Math.PI) / 180) * 10000) / 10000)}
        />
      );
    }
    const type = f.type === 'union' && typeof value === 'number' && f.variants?.includes('number') ? 'number' : f.type;
    switch (type) {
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
          const names = TUPLE_LABELS[`${f.key}${value.length}`] ?? value.map((_, i) => String(i));
          return (
            <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${value.length}, minmax(0, 1fr))` }}>
              {value.map((v, i) => (
                <NumberInput
                  key={i}
                  label={`${label} ${names[i]}`}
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
    <div className="grid grid-cols-[5.5rem_minmax(0,1fr)_auto] gap-x-2 gap-y-1.5 items-center">
      {fields.map((f) => {
        const value = record[f.key];
        const present = value !== undefined;
        if (present && f.type === 'object' && f.fields && value && typeof value === 'object' && !Array.isArray(value)) {
          // A nested object takes the full width: its name on a row, its fields indented under it.
          return (
            <div key={f.key} className="col-span-3 space-y-1">
              <div className="flex items-center">
                <span className="text-xs text-slate-400" title={f.description ?? f.key}>
                  {f.key}
                </span>
                {f.optional && (
                  <button
                    type="button"
                    aria-label={`${labelPrefix}remove ${f.key}`}
                    title="Remove"
                    className="ml-auto text-slate-500 hover:text-rose-300 text-xs px-1"
                    onClick={() => onSet(f.key, undefined)}
                  >
                    ×
                  </button>
                )}
              </div>
              {editor(f, value)}
            </div>
          );
        }
        return (
          <div key={f.key} className="contents">
            <label className="text-xs text-slate-400 truncate" title={f.description ?? f.key}>
              {f.key === 'yawRad' ? 'yaw °' : f.key}
            </label>
            {present ? (
              <div className="min-w-0">{editor(f, value)}</div>
            ) : (
              <button
                type="button"
                aria-label={`${labelPrefix}add ${f.key}`}
                className="text-left text-xs text-slate-500 hover:text-amber-300"
                onClick={() => onSet(f.key, starter?.(f) ?? starterValue(f))}
              >
                {f.defaultValue !== undefined ? `default ${JSON.stringify(f.defaultValue)} · set` : '+ add'}
              </button>
            )}
            {present && f.optional ? (
              <button
                type="button"
                aria-label={`${labelPrefix}remove ${f.key}`}
                title="Remove"
                className="text-slate-500 hover:text-rose-300 text-xs px-1"
                onClick={() => onSet(f.key, undefined)}
              >
                ×
              </button>
            ) : (
              <span />
            )}
          </div>
        );
      })}
    </div>
  );
}
