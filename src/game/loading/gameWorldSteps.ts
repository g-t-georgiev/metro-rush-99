import type { Steps } from '@metro/sim/engine/steps';
import type { GameEvents } from '../events/gameEvents';
import { GameWorld } from '../gameWorld';
import type { CitySelection } from '../services/CityPreference';
import { worldPartSteps } from './worldParts';

/**
 * Builds a game world ready to start, its first picture already drawn once
 * out of sight. Stopped halfway (another city was picked, the graphics
 * context was lost, something threw), it frees everything it made.
 */
export function* gameWorldSteps(canvas: HTMLCanvasElement, events: GameEvents, selection: CitySelection): Steps<GameWorld> {
  const made: Array<() => void> = [];
  let world: GameWorld | null = null;
  let finished = false;
  try {
    const parts = yield* worldPartSteps(canvas, selection, (free) => void made.push(free));
    world = new GameWorld(events, selection, parts);
    yield* world.prepareClassCars();
    yield* world.firstSteps();
    yield { part: 'drivers', done: 0.95 };
    world.drawOnce();
    yield { part: 'drivers', done: 1 };
    finished = true;
    return world;
  } finally {
    if (!finished) {
      if (world) world.stop();
      else for (const free of made.reverse()) free();
    }
  }
}
