import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header } from './common';

const Device = z.strictObject({
  bufferSec: z.number().min(0).max(0.15).describe('how much sound is kept ready, s: with too little a busy device leaves gaps, and all sounds come later by this much; 0 is the least the browser can do'),
  musicAheadSec: z.number().min(0.1).max(1).describe('how far ahead the radio plans its notes, s: a picture that takes longer, plus the sound kept ready, makes them late'),
  hallSec: z.number().min(0.1).max(2).describe('how long the engine echoes between walls, s; longer costs more'),
  hallFrom: z.number().min(0).max(1).describe('echoes weaker than this are left out, as they cost as much as strong ones; an open street has 0.04, one between tall buildings 0.16 to 0.3, a tunnel up to 0.56'),
  announcerVolume: z.number().min(0).max(1).describe('how loud the announcer is until the player sets it; the device makes that voice itself, which takes a phone\'s power from the game'),
});

/** What the sound costs a device. The game reads the one with id `default`. */
export const Mixer = z.strictObject({
  ...header(ContentFormat.Mixer),
  devices: z.strictObject({ phone: Device, others: Device }),
  silentBelow: z.number().min(0).max(0.02).describe('a loop at this level or less counts as silent, 0..1'),
  restSec: z.number().min(0.3).max(10).describe('one that was silent for so long is taken out of the mixer until it is heard again; long enough for it to fade out'),
});
export type Mixer = z.infer<typeof Mixer>;
