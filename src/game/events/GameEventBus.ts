/**
 * Minimal typed publish/subscribe bus. The game emits, the UI (through hooks in
 * `src/hooks`) subscribes. Listeners run synchronously in emit order; a listener
 * that throws is reported and does not stop the others.
 */
export type GameEventListener<T> = (payload: T) => void;

export class GameEventBus<M extends object> {
  private readonly listeners = new Map<keyof M, Set<GameEventListener<never>>>();

  public on<K extends keyof M>(type: K, listener: GameEventListener<M[K]>): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener as GameEventListener<never>);
    return () => {
      set.delete(listener as GameEventListener<never>);
    };
  }

  /** Payload-less events (`M[K]` is undefined) take no second argument. */
  public emit<K extends keyof M>(type: K, ...detail: M[K] extends undefined ? [] : [M[K]]): void {
    const payload = detail[0] as M[K];
    const set = this.listeners.get(type);
    if (!set || set.size === 0) return;
    for (const listener of Array.from(set)) {
      try {
        (listener as GameEventListener<M[K]>)(payload);
      } catch (err) {
        console.error(`[GameEventBus] listener for "${String(type)}" failed`, err);
      }
    }
  }

  public listenerCount(type: keyof M): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  public clear(): void {
    this.listeners.clear();
  }
}
