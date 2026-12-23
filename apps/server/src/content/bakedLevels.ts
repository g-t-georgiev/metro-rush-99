import type { Level } from '@metro/content';
import { bakeLevel, CityBake } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

const bakes = new WeakMap<Level, CityBake>();

/** A level's bake, made once and shared: the referee, the time trial check and the server-run cars all need it. */
export function bakedLevel(level: Level): CityBake {
  let bake = bakes.get(level);
  if (!bake) bakes.set(level, (bake = bakeLevel(level, GAME_CONTENT)));
  return bake;
}
