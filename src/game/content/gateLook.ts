import { ContentFormat, type GateLook } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): GateLook {
  const look = GAME_CONTENT.get(ContentFormat.GateLook, 'default');
  if (!look) throw new Error('No gate look "default" in content/catalog/gates/');
  return look;
}

/** How checkpoints stand in the world (`content/catalog/gates/default.json`). */
export const GATE_LOOK: GateLook = load();
