import { z } from 'zod';

/** Lowercase id: letters, digits, `_`, `-` and `.` (for namespaced ids such as `engine.v8-low`). */
export const Id = z
  .string()
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_.-]*$/, 'ids are lowercase letters, digits, "_", "-" or "."');

export const Finite = z.number().refine(Number.isFinite, 'must be a finite number');
export const Positive = z.number().positive();
export const NonNegative = z.number().nonnegative();
export const Unit = z.number().min(0).max(1);

/** `[x, y, z]` in metres; y is up. */
export const Vec3 = z.tuple([Finite, Finite, Finite]);

/** `#rrggbb` colour. */
export const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'colours are "#rrggbb"');

/** A fixed number, or `[min, max]` sampled per spawn from the level's seeded RNG. */
export const NumberRange = z.union([
  Finite,
  z.tuple([Finite, Finite]).refine(([lo, hi]) => lo <= hi, 'range must be [min, max] with min <= max'),
]);

/** Fields every content file starts with. Version 1 is the only format so far. */
export function header<F extends string>(format: F) {
  return {
    $schema: z.string().optional(),
    format: z.literal(format),
    version: z.literal(1),
    id: Id,
  };
}

/** Fields shared by catalog prefabs: a display name and optional single inheritance. */
export const prefabBase = {
  name: z.string().min(1).max(60),
  extends: Id.optional(),
};

/** How often somebody thinks, by how far from the player they are: a thought costs most of what they cost, and moving goes on every step. */
export const ThinkRate = z.strictObject({
  eachStepM: Positive.describe('nearer to the player than this, m, they think every step'),
  midEvery: z.number().int().min(1).max(4).describe('further off, every so many steps'),
  farM: Positive.describe('from here on, m, even less often'),
  farEvery: z.number().int().min(1).max(8).describe('namely every so many steps'),
});
export type ThinkRate = z.infer<typeof ThinkRate>;

/** One value for each time of day. */
export const byTime = <T extends z.ZodType>(value: T) => z.strictObject({ morning: value, noon: value, evening: value, night: value });
