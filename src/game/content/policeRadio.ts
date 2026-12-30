import { ContentFormat, type PoliceRadio } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): PoliceRadio {
  const radio = GAME_CONTENT.get(ContentFormat.PoliceRadio, 'default');
  if (!radio) throw new Error('No police radio "default" in content/catalog/radio/');
  return radio;
}

/** What is said over the police radio (`content/catalog/radio/default.json`). */
export const POLICE_RADIO: PoliceRadio = load();
