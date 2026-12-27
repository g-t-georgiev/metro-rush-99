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

/** Fixed choices for a text field (a prefab id, a marker id), by dotted path (`police.prefab`). */
type ChoicesFor = (path: string) => string[] | undefined;

/** An object with only the fields it has to have, each with a value the schema takes. */
const starterObject = (fields: readonly FieldSpec[], choicesFor?: ChoicesFor, path = '') =>
  Object.fromEntries(fields.filter((c) => !c.optional).map((c) => [c.key, starterValue(c, choicesFor, path)]));

/** A value to start an optional field with when the user adds it; `path` is where the field is. */
export function starterValue(f: FieldSpec, choicesFor?: ChoicesFor, path = ''): unknown {
  if (f.defaultValue !== undefined) return structuredClone(f.defaultValue);
  const at = `${path}${f.key}`;
  switch (f.type) {
    case 'number':
      return f.least ?? 0;
    case 'string':
      return choicesFor?.(at)?.[0] ?? '';
    case 'boolean':
      return false;
    case 'enum':
      return f.choices?.[0];
    case 'tuple':
      return (f.items ?? []).map(() => 0);
    case 'array':
      return Array.from({ length: f.least ?? 0 }, () => starterItem(f, choicesFor, path));
    case 'object':
      return starterObject(f.fields ?? [], choicesFor, `${at}.`);
    case 'union':
      return f.variants?.includes('number') ? 0 : {};
    default:
      return {};
  }
}

/** A new item for a list; of the block `type` where it has several. */
function starterItem(f: FieldSpec, choicesFor?: ChoicesFor, path = '', type = f.blocks?.[0].type): unknown {
  const at = `${path}${f.key}`;
  const block = f.blocks?.find((b) => b.type === type);
  if (block) return { type, ...starterObject(block.fields, choicesFor, `${at}.`) };
  return Array.isArray(f.each) ? starterObject(f.each, choicesFor, `${at}.`) : (choicesFor?.(at)?.[0] ?? '');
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

const smallButton = 'px-1 text-xs text-slate-500 hover:text-amber-300 disabled:opacity-30';

/** A list, item by item: text, objects, or blocks of several types. */
function ListEditor({ field, items, label, path, choicesFor, newItem, onChange }: { field: FieldSpec; items: unknown[]; label: string; path: string; onChange: (items: unknown[]) => void } & Pick<SchemaFormProps, 'choicesFor' | 'newItem'>) {
  const at = `${path}${field.key}`;
  const put = (i: number, item: unknown) => onChange(items.map((old, j) => (j === i ? item : old)));
  const swap = (i: number, by: -1 | 1) => onChange(items.map((old, j) => (j === i ? items[i + by] : j === i + by ? items[i] : old)));
  const add = (type?: string) => onChange([...items, (type === undefined && newItem?.(at, items)) || starterItem(field, choicesFor, path, type)]);
  return (
    <ol className="space-y-2 border-l border-slate-700 pl-3 ml-1">
      {items.map((item, i) => {
        const name = `${label}[${i}]`;
        const record = item as Record<string, unknown>;
        const fields = field.blocks ? (field.blocks.find((b) => b.type === record.type)?.fields ?? []) : field.each;
        const choices = choicesFor?.(at);
        return (
          <li key={i} className="space-y-1">
            <div className="flex items-center gap-1">
              {Array.isArray(fields) ? (
                <span className="flex-1 text-xs font-semibold text-slate-300">{field.blocks ? String(record.type) : `${i + 1}. ${record.title ?? record.id ?? ''}`}</span>
              ) : (
                <div className="min-w-0 flex-1">
                  {choices ? (
                    <select aria-label={name} className={inputClass} value={String(item)} onChange={(e) => put(i, e.target.value)}>
                      {[...new Set([String(item), ...choices])].map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  ) : (
                    <TextInput label={name} value={String(item)} onCommit={(v) => put(i, v)} />
                  )}
                </div>
              )}
              {!field.blocks && (
                <>
                  <button type="button" aria-label={`move ${name} up`} className={smallButton} disabled={i === 0} onClick={() => swap(i, -1)}>
                    ↑
                  </button>
                  <button type="button" aria-label={`move ${name} down`} className={smallButton} disabled={i === items.length - 1} onClick={() => swap(i, 1)}>
                    ↓
                  </button>
                </>
              )}
              <button
                type="button"
                aria-label={`remove ${name}`}
                title={items.length <= (field.least ?? 0) ? `At least ${field.least} needed` : 'Remove'}
                className={smallButton}
                disabled={items.length <= (field.least ?? 0)}
                onClick={() => onChange(items.filter((_, j) => j !== i))}
              >
                ×
              </button>
            </div>
            {Array.isArray(fields) && fields.length > 0 && (
              <SchemaForm
                fields={fields}
                value={record}
                choicesFor={choicesFor}
                newItem={newItem}
                labelPrefix={`${name}.`}
                path={`${at}.`}
                onSet={(k, v) => {
                  const next = { ...record };
                  if (v === undefined) delete next[k];
                  else next[k] = v;
                  put(i, next);
                }}
              />
            )}
          </li>
        );
      })}
      <li>
        {field.blocks ? (
          <select aria-label={`add to ${label}`} className={inputClass} value="" onChange={(e) => add(e.target.value)}>
            <option value="">+ add…</option>
            {field.blocks.map((b) => (
              <option key={b.type}>{b.type}</option>
            ))}
          </select>
        ) : (
          <button type="button" aria-label={`add to ${label}`} className="text-xs text-slate-500 hover:text-amber-300" onClick={() => add()}>
            + add
          </button>
        )}
      </li>
    </ol>
  );
}

export interface SchemaFormProps {
  fields: FieldSpec[];
  value: Record<string, unknown>;
  onSet: (key: string, value: unknown) => void;
  choicesFor?: ChoicesFor;
  /** The value an optional field starts with when added; falls back to its default or an empty value. */
  starter?: (f: FieldSpec) => unknown;
  /** A new item for the list at this path; falls back to one with only what the schema asks for. */
  newItem?: (path: string, items: readonly unknown[]) => unknown;
  /** Prefix for input labels, so two forms on a page stay distinct. */
  labelPrefix?: string;
  /** Dotted path of this form inside its parent form. */
  path?: string;
}

/** A form for one object of the level, built from its schema fields. */
export function SchemaForm({ fields, value: record, onSet, choicesFor, starter, newItem, labelPrefix = '', path = '' }: SchemaFormProps) {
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
            newItem={newItem}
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
    if ((f.each || f.blocks) && Array.isArray(value)) {
      return <ListEditor field={f} items={value} label={label} path={path} choicesFor={choicesFor} newItem={newItem} onChange={(items) => onSet(f.key, items)} />;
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
        const nested = f.type === 'object' ? f.fields && value && typeof value === 'object' && !Array.isArray(value) : (f.each || f.blocks) && Array.isArray(value);
        if (present && nested) {
          // A nested object or list takes the full width: its name on a row, its fields indented under it.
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
                onClick={() => onSet(f.key, starter?.(f) ?? starterValue(f, choicesFor, path))}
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
