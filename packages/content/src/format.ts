/**
 * Writes a content file the way the hand-written level files look: the top
 * level and its direct children expanded one key or item per line; a list of
 * objects or lists, and an object holding an object, always one item per line; anything else deeper on one
 * line (`{"kind": "building", "at": [1, 0, 2]}`) unless that line would pass
 * `width` characters. Saved and exported files then diff cleanly
 * against the files in the repository.
 */
export function formatContentJson(value: unknown, width = 120): string {
  return `${write(value, 0, 0, width)}\n`;
}

/** Below this depth, objects and arrays always open up. */
const EXPANDED_DEPTH = 2;

function inline(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(inline).join(', ')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}: ${inline(v)}`).join(', ')}}`;
  }
  return JSON.stringify(value);
}

/** A list whose items are objects or lists: one item per line, wherever it is. */
function isListOfThings(value: unknown): boolean {
  return Array.isArray(value) && value.some((v) => v !== null && typeof v === 'object');
}

/** Whether the value holds such a list, or an object holds another object, which forces it open. */
function holdsListOfThings(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (isListOfThings(value)) return true;
  if (!Array.isArray(value) && Object.values(value).some((v) => v !== null && typeof v === 'object' && !Array.isArray(v))) return true;
  return Object.values(value).some(holdsListOfThings);
}

function write(value: unknown, depth: number, indent: number, width: number): string {
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  const isArray = Array.isArray(value);
  const entries = isArray ? (value as unknown[]).map((v) => [null, v] as const) : Object.entries(value).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return isArray ? '[]' : '{}';
  const one = inline(value);
  if (depth >= EXPANDED_DEPTH && !holdsListOfThings(value) && indent + one.length <= width) return one;
  const pad = ' '.repeat(indent + 2);
  const lines = entries.map(([k, v]) => {
    const key = k === null ? '' : `${JSON.stringify(k)}: `;
    return `${pad}${key}${write(v, depth + 1, indent + 2, width)}`;
  });
  const [open, close] = isArray ? ['[', ']'] : ['{', '}'];
  return `${open}\n${lines.join(',\n')}\n${' '.repeat(indent)}${close}`;
}
