import type { Level } from '@metro/content';
import { runSteps, type Steps } from '@metro/sim/engine/steps';
import { bakeLevelSteps, CityBake, forgetLooks } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

/** Ahead of time it bakes this long at a time, then leaves the server alone for this long, ms. */
const SLICE_MS = 8;
const PAUSE_MS = 4;

const bakes = new WeakMap<Level, CityBake>();
/** Bakes begun ahead of time and not finished yet. */
const begun = new WeakMap<Level, Steps<CityBake>>();

/**
 * A level's bake, made once and shared: the referee, the time trial check and
 * the server-run cars all need it. What is only for drawing it is let go. One
 * that is being made ahead of time is finished at once, from where it is.
 */
export function bakedLevel(level: Level): CityBake {
  let bake = bakes.get(level);
  if (!bake) {
    const steps = begun.get(level) ?? bakeLevelSteps(level, GAME_CONTENT);
    begun.delete(level);
    bakes.set(level, (bake = forgetLooks(runSteps(steps))));
  }
  return bake;
}

export function isBaked(level: Level): boolean {
  return bakes.has(level);
}

/**
 * Bakes levels one after the other before anybody asks for them, with breaks
 * in which the server answers its players: a whole city in one go would keep
 * all rooms waiting for a second or more. Returns what stops it.
 */
export function bakeAhead(levels: readonly Level[]): () => void {
  const left = [...levels];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slice = (): void => {
    timer = undefined;
    while (left.length > 0 && bakes.has(left[0])) left.shift();
    if (left.length === 0) return;
    const [level] = left;
    const steps = begun.get(level) ?? bakeLevelSteps(level, GAME_CONTENT);
    begun.set(level, steps);
    try {
      const until = performance.now() + SLICE_MS;
      do {
        const next = steps.next();
        if (!next.done) continue;
        bakes.set(level, forgetLooks(next.value));
        begun.delete(level);
        break;
      } while (performance.now() < until);
    } catch (err) {
      // Whoever needs it is told again when they ask for it.
      console.warn(`[levels] could not bake "${level.id}":`, err);
      begun.delete(level);
      left.shift();
    }
    timer = setTimeout(slice, PAUSE_MS);
    timer.unref?.();
  };
  timer = setTimeout(slice, 0);
  timer.unref?.();
  return () => {
    clearTimeout(timer);
    for (const level of left) begun.delete(level);
    left.length = 0;
  };
}
