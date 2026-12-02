import { z } from 'zod';
import { ContentFormat, MATERIALS } from '../kinds';
import { header, HexColor, Id, NonNegative, Positive, prefabBase } from './common';

/** Kinds a structure prefab can be; vehicles and pedestrians have their own formats. */
export const STRUCTURE_KINDS = ['building', 'landmark', 'prop', 'ramp'] as const;

/** Where a structure's shape comes from: a procedural builder by name, or (later) a mesh file. */
export const MeshSource = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('procedural'), builder: Id }),
  z.strictObject({ type: z.literal('mesh'), url: z.string().min(1) }),
]);

export const StructurePrefab = z.strictObject({
  ...header(ContentFormat.Structure),
  ...prefabBase,
  kind: z.enum(STRUCTURE_KINDS),
  mesh: MeshSource,
  material: z.enum(MATERIALS).optional(),
  /** Colour multiplied over the material, `#ffffff` for none. */
  tint: HexColor.optional(),
  /** Default footprint and height in metres; a placement may override it. */
  size: z.tuple([Positive, Positive, Positive]).optional(),
  collider: z.enum(['box', 'none']).default('box'),
  /** Props only: a breakable, physics-driven object that counts toward Rampage. */
  breakable: z
    .strictObject({
      mass: Positive.describe('kg'),
      breakImpulse: NonNegative,
      scoreValue: NonNegative.int().default(1),
      /** Contact radius against cars, metres; defaults to the footprint's half diagonal. */
      radius: Positive.optional(),
    })
    .optional(),
  mapLabel: z.string().max(40).optional(),
});
export type StructurePrefab = z.infer<typeof StructurePrefab>;
