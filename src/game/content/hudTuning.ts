import { ContentFormat, type HudTuning } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): HudTuning {
  const tuning = GAME_CONTENT.get(ContentFormat.HudTuning, 'default');
  if (!tuning) throw new Error('No HUD tuning "default" in content/catalog/hud/');
  return tuning;
}

/** When the driving screen speaks up (`content/catalog/hud/default.json`). */
export const HUD_TUNING: HudTuning = load();
