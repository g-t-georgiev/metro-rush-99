import { z } from 'zod';
import { ContentFormat, RADIO_KINDS } from '../kinds';
import { header, Positive } from './common';

/** What a wording can have filled in. */
export const RADIO_BLANKS = ['unit', 'place', 'heading', 'way'] as const;
const BLANK = /\{([^}]*)\}/g;

const Wording = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .refine((s) => [...s.matchAll(BLANK)].every(([, name]) => (RADIO_BLANKS as readonly string[]).includes(name)) && !/[{}]/.test(s.replace(BLANK, '')), {
    message: `only these blanks can be filled: ${RADIO_BLANKS.map((b) => `{${b}}`).join(', ')}`,
  });

/** Whether a wording can be said whatever is known; who it is about always is. */
const alwaysFits = (wording: string): boolean => !/\{(?!unit\})/.test(wording);

const Line = z
  .strictObject({
    by: z.enum(['dispatch', 'unit', 'air']).describe('who says it: the control room, the police car it is about, or the helicopter'),
    say: z.array(Wording).min(3).describe('one of these'),
    close: z.array(Wording).optional().describe('or one of these, by a car that is near the place'),
    plain: z.array(Wording).optional().describe('one of these where none of the others can be filled in: no street has a name there, or the car stands'),
  })
  .refine((l) => l.say.some(alwaysFits) || (l.plain?.some(alwaysFits) ?? false), { message: 'needs a wording in `say` or `plain` that no place or way has to be filled into' });

/**
 * What is said over the police radio: for each thing that happens a call, and what the other side answers. `{unit}` is the police car's call sign,
 * `{place}` "on Spring near 5th" (or "300 m north"), `{heading}` "heading east" of the player, `{way}` the same of the police car with its street.
 * The game reads the one with id `default`.
 */
export const PoliceRadio = z.strictObject({
  ...header(ContentFormat.PoliceRadio),
  names: z
    .strictObject({ dispatch: z.string().min(1), air: z.string().min(1), car: z.string().min(1).describe('a usual police car, before its number; special ones go by the name of their vehicle') })
    .describe('what each calls itself'),
  maxChars: z.number().int().min(40).describe('no line is longer than this once it is filled in, speaker included'),
  crossingM: Positive.describe('a crossing further from a place than this is not named for it, m'),
  closeM: Positive.describe('a car this near a place is close to it, m'),
  lines: z.record(z.enum(RADIO_KINDS), z.strictObject({ call: Line, answer: Line.optional() })),
});
export type PoliceRadio = z.infer<typeof PoliceRadio>;
export type RadioLine = z.infer<typeof Line>;
