import { ContentCatalog, ContentFormat } from '@metro/content';
import type { LevelDoc } from './levelEdits';

type EntityDoc = NonNullable<LevelDoc['entities']>[number];

/** What to call an entity on screen: its prefab's name, a marker's label, else its kind. */
export function entityName(e: EntityDoc, catalog: ContentCatalog): string {
  if (e.kind === 'marker') return e.label ?? e.id;
  if ('prefab' in e) return catalog.get(ContentFormat.Structure, e.prefab)?.name ?? e.prefab;
  return e.kind;
}

/** Several entities by name when they are one, else by how many there are. */
export function namesOf(entities: readonly EntityDoc[], catalog: ContentCatalog): string {
  return entities.length === 1 ? entityName(entities[0], catalog) : `${entities.length} things`;
}

const PLACE_KEYS = ['at', 'rect', 'points', 'line', 'x', 'pillars'];

/**
 * What an edit did, in a few words for the Undo button ("move Brick block").
 * Edits keep what they don't change as the same object, so comparing the two
 * levels by identity is quick and needs no help from the edit itself.
 */
export function describeEdit(before: LevelDoc, after: LevelDoc, catalog: ContentCatalog): string {
  const a = before.entities ?? [];
  const b = after.entities ?? [];
  if (before.missions !== after.missions && a.length === b.length) return missionEdit(before, after);
  if (a !== b) {
    const was = new Set(a);
    const now = new Set(b);
    if (b.length < a.length && b.every((e) => was.has(e))) return `delete ${namesOf(a.filter((e) => !now.has(e)), catalog)}`;
    if (b.length > a.length && a.every((e) => now.has(e))) return `add ${namesOf(b.filter((e) => !was.has(e)), catalog)}`;
    if (a.length !== b.length) return 'fill block';
    const changed = b.flatMap((e, i) => (e === a[i] ? [] : [{ from: a[i] as Record<string, unknown>, to: e }]));
    const keys = new Set(changed.flatMap(({ from, to }) => [...Object.keys(from), ...Object.keys(to)].filter((k) => from[k] !== (to as Record<string, unknown>)[k])));
    const what = keys.has('gate') ? 'change gate' : keys.has('yawRad') ? 'turn' : [...keys].every((k) => PLACE_KEYS.includes(k)) ? 'move' : 'change';
    return `${what} ${namesOf(changed.map((c) => c.to), catalog)}`;
  }
  if (before.roads !== after.roads) {
    if (before.roads.shortcuts !== after.roads.shortcuts) {
      const n = (after.roads.shortcuts?.length ?? 0) - (before.roads.shortcuts?.length ?? 0);
      return n > 0 ? 'add shortcut' : n < 0 ? 'delete shortcut' : 'change shortcut';
    }
    const n = roadCount(after) - roadCount(before);
    return n > 0 ? 'add road' : n < 0 ? 'delete road' : 'change road';
  }
  if (before.signals !== after.signals) return 'change traffic lights';
  if (before.population !== after.population) return 'change population';
  return 'change level';
}

function missionEdit(before: LevelDoc, after: LevelDoc): string {
  const n = (after.missions ?? []).length - (before.missions ?? []).length;
  return n > 0 ? 'add mission' : n < 0 ? 'delete mission' : 'change mission';
}

function roadCount(doc: LevelDoc): number {
  const g = doc.roads.grid;
  return (doc.roads.paths?.length ?? 0) + (g?.avenuesX?.length ?? 0) + (g?.streetsZ?.length ?? 0);
}
