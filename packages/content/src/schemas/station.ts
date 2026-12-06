import { z } from 'zod';
import { ContentFormat, MUSIC_SCALE_NAMES, MusicScale } from '../kinds';
import { Envelope, SoundFilter } from './sound';
import { header, Positive, Unit } from './common';

/**
 * One synth or drum of a station. Pitched instruments follow the notes their
 * track plays; noise and `freqHz` instruments are unpitched hits (hats,
 * snares, kicks).
 */
export const StationInstrument = z.strictObject({
  source: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('oscillator'), wave: z.enum(['sine', 'square', 'sawtooth', 'triangle']) }),
    z.strictObject({ type: z.literal('noise'), color: z.enum(['white', 'pink', 'brown']) }),
  ]),
  /** A fixed pitch: the instrument ignores its track's notes (a kick drum). */
  freqHz: Positive.optional(),
  filter: SoundFilter.optional(),
  /** Gain over each note; a held note (`-` in the pattern) stays at `sustain` until it ends. */
  envelope: Envelope,
  gain: Unit.default(0.5),
  /** Starts `ratio` times higher and falls to the note over `ms`: kicks and toms. */
  drop: z.strictObject({ ratio: z.number().min(1).max(16), ms: Positive }).optional(),
  /** Detuned copies for a wider sound. */
  unison: z.strictObject({ voices: z.number().int().min(2).max(4), detuneCents: z.number().min(0).max(50) }).optional(),
  /** -1 left .. 1 right. */
  pan: z.number().min(-1).max(1).default(0),
});
export type StationInstrument = z.infer<typeof StationInstrument>;

/**
 * A loop of steps. `pattern` has one character per step: `x` plays, `X`
 * plays accented, `-` holds the note before, `.` rests. It repeats every
 * pattern length, so a 32-step pattern spans two bars of 16.
 */
export const StationTrack = z.strictObject({
  instrument: z.string().min(1),
  pattern: z.string().regex(/^[xX.-]+$/, 'patterns use x, X, - and .').max(256),
  /**
   * `hit` plays the instrument as it is; `note` plays one note per hit, taking
   * `degrees` in turn; `chord` plays every degree at once.
   */
  play: z.enum(['hit', 'note', 'chord']).default('hit'),
  /** Scale degrees above the bar's chord root: 0 the root, 2 the third, 4 the fifth, 7 an octave. */
  degrees: z.array(z.number().int().min(-14).max(21)).min(1).optional(),
  octave: z.number().int().min(-3).max(3).default(0),
  gain: Unit.default(1),
  /** The track plays only while the music's intensity (calm 0 .. police chase 1) is in this band. */
  minIntensity: Unit.default(0),
  maxIntensity: Unit.default(1),
});
export type StationTrack = z.infer<typeof StationTrack>;

/**
 * An in-car radio station as data: tempo, key, a chord progression (one
 * scale degree per bar) and instruments playing step patterns over it.
 * `src/engine/music.ts` plays it live, so every station is an original,
 * endless tune.
 */
export const StationDefinition = z
  .strictObject({
    ...header(ContentFormat.Station),
    name: z.string().min(1).max(40),
    /** Shown on the dial, e.g. "99.1". */
    frequency: z.string().regex(/^\d{2,3}\.\d$/, 'a dial frequency such as "99.1"'),
    tagline: z.string().max(80).optional(),
    /** Position on the dial when cycling stations; lower comes first. */
    order: z.number().int().default(100),
    bpm: z.number().min(50).max(200),
    /** Delays every second step by this fraction of a step. */
    swing: z.number().min(0).max(0.5).default(0),
    stepsPerBar: z.number().int().min(4).max(32).default(16),
    /** MIDI note of the key's root (57 = A3). */
    rootMidi: z.number().int().min(24).max(84),
    scale: z.enum(MUSIC_SCALE_NAMES as [MusicScale, ...MusicScale[]]),
    /** The chord root of each bar, as a scale degree; the list loops. */
    progression: z.array(z.number().int().min(-7).max(14)).min(1).max(64),
    gain: Unit.default(0.6),
    instruments: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]*$/), StationInstrument),
    tracks: z.array(StationTrack).min(1).max(16),
  })
  .superRefine((station, ctx) => {
    station.tracks.forEach((track, i) => {
      if (!station.instruments[track.instrument]) {
        ctx.addIssue({ code: 'custom', path: ['tracks', i, 'instrument'], message: `no instrument "${track.instrument}"` });
      }
      if (track.minIntensity > track.maxIntensity) {
        ctx.addIssue({ code: 'custom', path: ['tracks', i, 'minIntensity'], message: 'minIntensity is above maxIntensity' });
      }
    });
  });
export type StationDefinition = z.infer<typeof StationDefinition>;
