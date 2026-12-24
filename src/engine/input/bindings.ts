import { DEFAULT_KEY_BINDINGS, GameAction, KeyBindingMap } from '@metro/sim/engine/input/types';

/** Each action holds at most a primary and a secondary key. */
export const MAX_KEYS_PER_ACTION = 2;

function cloneBindings(b: Readonly<KeyBindingMap>): KeyBindingMap {
  const out = {} as KeyBindingMap;
  for (const action of Object.keys(b) as GameAction[]) out[action] = [...b[action]];
  return out;
}

export interface RebindResult {
  bindings: KeyBindingMap;
  /** The action that had this key before, if it was another one. */
  takenFrom: GameAction | null;
}

/**
 * Make `code` the primary key of `action`. A key drives exactly one action, so
 * any other action that used it loses it; if that leaves it with no key at
 * all, it gets the key `action` just gave up (a swap) so nothing is unbound
 * by surprise.
 */
export function rebindKey(current: Readonly<KeyBindingMap>, action: GameAction, code: string): RebindResult {
  const bindings = cloneBindings(current);
  const previous = bindings[action];
  const next = [code, ...previous.filter((c) => c !== code)].slice(0, MAX_KEYS_PER_ACTION);
  const dropped = previous.filter((c) => !next.includes(c));
  bindings[action] = next;

  let takenFrom: GameAction | null = null;
  for (const other of Object.keys(bindings) as GameAction[]) {
    if (other === action || !bindings[other].includes(code)) continue;
    takenFrom = other;
    bindings[other] = bindings[other].filter((c) => c !== code);
    if (bindings[other].length === 0 && dropped.length > 0) bindings[other] = [dropped[0]];
  }
  return { bindings, takenFrom };
}

/**
 * Bindings saved before M became the map's key (it was the next event's, and
 * the map had Y): whoever left those two alone gets the new keys, unless
 * they gave J to something else. A choice of their own is kept.
 */
export function upgradeSavedBindings(saved: unknown): unknown {
  if (!saved || typeof saved !== 'object') return saved;
  const parsed = saved as Partial<Record<GameAction, unknown>>;
  const { nextMission, openWorldMap, ...rest } = parsed;
  if (String(nextMission) !== 'KeyM' || String(openWorldMap) !== 'KeyY') return saved;
  const taken = Object.values(rest).some((keys) => Array.isArray(keys) && keys.includes(DEFAULT_KEY_BINDINGS.nextMission[0]));
  return { ...rest, openWorldMap: DEFAULT_KEY_BINDINGS.openWorldMap, nextMission: taken ? [] : DEFAULT_KEY_BINDINGS.nextMission };
}

/**
 * Bindings loaded from storage: unknown actions and junk values are ignored,
 * missing actions get their defaults, and a key listed under several actions
 * (saved by older versions) stays only with the first of them.
 */
export function sanitizeBindings(saved: unknown): KeyBindingMap {
  const bindings = cloneBindings(DEFAULT_KEY_BINDINGS);
  if (!saved || typeof saved !== 'object') return bindings;
  const parsed = saved as Partial<Record<GameAction, unknown>>;
  for (const action of Object.keys(DEFAULT_KEY_BINDINGS) as GameAction[]) {
    const val = parsed[action];
    if (Array.isArray(val) && val.every((v) => typeof v === 'string')) {
      bindings[action] = [...new Set(val as string[])].slice(0, MAX_KEYS_PER_ACTION);
    }
  }
  const seen = new Set<string>();
  for (const action of Object.keys(bindings) as GameAction[]) {
    bindings[action] = bindings[action].filter((code) => {
      if (seen.has(code)) return false;
      seen.add(code);
      return true;
    });
  }
  return bindings;
}
