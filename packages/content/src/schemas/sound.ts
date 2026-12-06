import { z } from 'zod';
import { ContentFormat, SOUND_BUSES } from '../kinds';
import { Finite, header, NonNegative, Positive, Unit } from './common';

const SoundSource = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('oscillator'),
    wave: z.enum(['sine', 'square', 'sawtooth', 'triangle']),
    freqHz: Positive,
    detuneCents: Finite.optional(),
    /** Random detune per play, ± this many cents, so repeats don't sound identical. */
    jitterCents: NonNegative.optional(),
    /** Slide the pitch to `toHz` over `ms` after the voice starts (exponential). */
    glide: z.strictObject({ toHz: Positive, ms: Positive }).optional(),
  }),
  z.strictObject({ type: z.literal('noise'), color: z.enum(['white', 'pink', 'brown']) }),
  z.strictObject({ type: z.literal('sample'), url: z.string().min(1), playbackRate: Positive.optional() }),
]);

export const SoundFilter = z.strictObject({
  type: z.enum(['lowpass', 'highpass', 'bandpass', 'notch', 'peaking']),
  freqHz: Positive,
  q: Positive.optional(),
  gainDb: Finite.optional(),
});

/**
 * Gain over time. A one-shot rises over `attackMs`, falls to `sustain` over
 * `decayMs`, then fades out over `releaseMs`; a held sustain of 1 with a long
 * decay is a hold. Ramps are exponential, as the ear hears them.
 */
export const Envelope = z.strictObject({
  attackMs: NonNegative,
  decayMs: NonNegative.optional(),
  sustain: Unit.optional(),
  releaseMs: NonNegative,
});

const Voice = z.strictObject({
  source: SoundSource,
  filter: SoundFilter.optional(),
  envelope: Envelope.optional(),
  gain: Unit.default(1),
  /** Start this long after the sound does (arpeggios). */
  delayMs: NonNegative.default(0),
});

/**
 * One game value (rpm, throttle, intensity…) driving one or more audio params.
 * The value is clamped to `range` and mapped linearly (or exponentially) onto
 * each target's `map`. When several params drive the same target, their
 * mapped values add up (filter = 220 + 780·rpm + 260·throttle).
 */
const ParamBinding = z.strictObject({
  range: z.tuple([Finite, Finite]),
  /** How quickly targets follow a new value: the time constant of the glide. */
  smoothMs: NonNegative.default(40),
  drives: z
    .array(
      z.strictObject({
        target: z.string().regex(/^(master\.gain|voices\[\d+\]\.(source\.freqHz|source\.playbackRate|filter\.freqHz|filter\.q|gain))$/, 'unknown param target'),
        map: z.tuple([Finite, Finite]),
        curve: z.enum(['linear', 'exp']).default('linear'),
      }),
    )
    .min(1),
});

/**
 * A sound as data: Web Audio voices (oscillators, noise or audio files) with
 * filters and envelopes, plus bindings from game values to their params.
 * `src/engine/soundPlayer.ts` plays them: a looping sound runs until stopped
 * and follows its params; a one-shot plays its envelopes and ends.
 * `master.gain` is the sound's own output level (starting at `gain`).
 */
export const SoundDefinition = z
  .strictObject({
    ...header(ContentFormat.Sound),
    bus: z.enum(SOUND_BUSES),
    loop: z.boolean().default(false),
    gain: Unit.default(1),
    voices: z.array(Voice).min(1),
    params: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]*$/), ParamBinding).optional(),
    variants: z
      .strictObject({ pitch: z.tuple([Positive, Positive]).optional(), gain: z.tuple([Unit, Unit]).optional() })
      .optional(),
  })
  .superRefine((sound, ctx) => {
    for (const [name, binding] of Object.entries(sound.params ?? {})) {
      binding.drives.forEach((drive, i) => {
        const voice = /^voices\[(\d+)\]/.exec(drive.target);
        if (voice && Number(voice[1]) >= sound.voices.length) {
          ctx.addIssue({
            code: 'custom',
            path: ['params', name, 'drives', i, 'target'],
            message: `voice ${voice[1]} does not exist (sound has ${sound.voices.length})`,
          });
        }
      });
    }
  });
export type SoundDefinition = z.infer<typeof SoundDefinition>;
