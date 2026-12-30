import { ContentFormat, type Mixer } from '@metro/content';
import type { AudioEngineOptions } from '../../engine/audio';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): Mixer {
  const numbers = GAME_CONTENT.get(ContentFormat.Mixer, 'default');
  if (!numbers) throw new Error('No mixer numbers "default" in content/catalog/mixer/');
  return numbers;
}

/** What the sound costs a device (`content/catalog/mixer/default.json`). */
export const MIXER: Mixer = load();

/** What `AudioEngine` is told of it, on a phone and elsewhere. */
export function soundCosts(phone: boolean): Pick<AudioEngineOptions, 'bufferSec' | 'musicAheadSec' | 'hall' | 'rest'> {
  const { devices, silentBelow, restSec } = MIXER;
  const { bufferSec, musicAheadSec, hallSec, hallFrom } = devices[phone ? 'phone' : 'others'];
  return { bufferSec, musicAheadSec, hall: { sec: hallSec, from: hallFrom }, rest: { silentBelow, restSec } };
}
