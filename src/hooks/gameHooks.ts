import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { GameEventMap, GameStateEventKey, HostState } from '../game/events/gameEvents';
import type { GameWorld } from '../game/gameWorld';
import { useGameHost } from './GameHostContext';

/**
 * Ref callback for the game canvas. Mounting the canvas attaches the host
 * (which builds the world and starts its loop); unmounting detaches it.
 * React never drives the loop itself.
 */
export function useGameCanvas(): (canvas: HTMLCanvasElement | null) => void {
  const host = useGameHost();
  return useCallback(
    (canvas: HTMLCanvasElement | null) => {
      if (canvas) host.attach(canvas);
      else host.detach();
    },
    [host],
  );
}

/** Run `handler` on every `type` event (side effects, no re-render). The latest handler is always used. */
export function useGameEventListener<K extends keyof GameEventMap>(
  type: K,
  handler: (payload: GameEventMap[K]) => void,
): void {
  const host = useGameHost();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  useEffect(() => host.events.on(type, (payload) => handlerRef.current(payload)), [host, type]);
}

/**
 * Subscribes a component to one state event and returns its latest payload
 * (same contract as the Pac-Man `useGameEvent`). The host caches the last
 * payload, so a component mounted late still starts from the current value.
 */
export function useGameEvent<K extends GameStateEventKey>(type: K): GameEventMap[K] | undefined;
export function useGameEvent<K extends GameStateEventKey>(type: K, fallback: GameEventMap[K]): GameEventMap[K];
export function useGameEvent<K extends GameStateEventKey>(
  type: K,
  fallback?: GameEventMap[K],
): GameEventMap[K] | undefined {
  const host = useGameHost();
  const subscribe = useCallback((notify: () => void) => host.events.on(type, notify), [host, type]);
  const value = useSyncExternalStore(subscribe, () => host.getLatest(type));
  return value ?? fallback;
}

/**
 * Subscribe to a slice of a state event. The component re-renders only when
 * `isEqual(previous, next)` is false, so a widget that reads only speed does
 * not re-render for every telemetry field. The selection is cached per
 * payload, so `selector` must only depend on the payload.
 */
export function useGameSelector<K extends GameStateEventKey, S>(
  type: K,
  selector: (value: GameEventMap[K]) => S,
  fallback: S,
  isEqual: (a: S, b: S) => boolean = Object.is,
): S {
  const host = useGameHost();
  const cache = useRef<{ source: unknown; selected: S } | null>(null);
  const subscribe = useCallback((notify: () => void) => host.events.on(type, notify), [host, type]);
  const getSnapshot = (): S => {
    const source = host.getLatest(type);
    const prev = cache.current;
    // Same payload as last time (including "nothing yet"): hand back the same
    // selection so useSyncExternalStore sees a stable snapshot.
    if (prev && prev.source === source) return prev.selected;
    const next = source === undefined ? fallback : selector(source);
    if (prev && isEqual(prev.selected, next)) {
      cache.current = { source, selected: prev.selected };
      return prev.selected;
    }
    cache.current = { source, selected: next };
    return next;
  };
  return useSyncExternalStore(subscribe, getSnapshot);
}

export function useHostState(): HostState {
  const host = useGameHost();
  const subscribe = useCallback((notify: () => void) => host.events.on('HOST_STATE', notify), [host]);
  return useSyncExternalStore(subscribe, () => host.getState());
}

/** The running GameWorld for issuing commands (null until attached, swapped after a context restore). */
export function useGameWorld(): GameWorld | null {
  const host = useGameHost();
  return useSyncExternalStore(
    useCallback((notify: () => void) => host.subscribeWorld(notify), [host]),
    () => host.getWorld(),
  );
}

/** Hold the simulation paused while `active` is true (e.g. while a menu is open). */
export function usePauseWhile(reason: string, active: boolean): void {
  const host = useGameHost();
  useEffect(() => {
    host.setPauseReason(reason, active);
    return () => host.setPauseReason(reason, false);
  }, [host, reason, active]);
}
