import { ContentCatalog, ContentFormat } from '@metro/content';
import type { LevelDoc } from './levelEdits';
import { SchemaForm, starterValue } from './SchemaForm';
import { entityFields } from './schemaFields';

type EntityDoc = NonNullable<LevelDoc['entities']>[number];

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

/** The selected entity: its schema form, problems, and delete/duplicate. */
export function Inspector({ entity, index, catalog, errors, onSet, onDelete, onDuplicate }: InspectorProps) {
  const prefabs =
    'prefab' in entity
      ? catalog
          .all(ContentFormat.Structure)
          .filter((s) => s.kind === entity.kind)
          .map((s) => s.id)
          .sort()
      : undefined;

  return (
    <div className="space-y-2" data-testid="inspector">
      <div className="flex items-center gap-2">
        <span className="text-xs uppercase tracking-wide text-slate-400">{entity.kind}</span>
        <span className="text-xs text-slate-500 font-mono">entities[{index}]</span>
        <span className="ml-auto flex gap-1">
          <button type="button" onClick={onDuplicate} className="text-xs px-2 py-0.5 border border-slate-700 hover:border-amber-400" title="Make a copy, then click where it should go (Ctrl+D)">
            Copy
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
      <SchemaForm
        fields={entityFields(entity.kind)}
        value={entity as Record<string, unknown>}
        onSet={onSet}
        choicesFor={(key) => (key === 'prefab' ? prefabs : undefined)}
        starter={(f) => {
          if (f.key === 'size' && 'prefab' in entity) {
            const size = catalog.get(ContentFormat.Structure, entity.prefab)?.size;
            if (size) return [...size];
          }
          if (f.key === 'id' && f.defaultValue === undefined) return entity.kind;
          return starterValue(f);
        }}
      />
    </div>
  );
}
