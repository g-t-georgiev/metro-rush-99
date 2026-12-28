/*
 * Which faces of a car are lamps. Every vertex of a car's mesh carries its
 * lamp (`MeshData.lamps`), so paint of the same color never glows or blinks.
 * A front or rear lamp on the left (x < 0) signals left, on the right right.
 */
export const LampKind = {
  None: 0,
  Head: 1,
  /** Tail and brake light in one; its outer part blinks amber as the rear turn signal. */
  Rear: 2,
  /** A turn signal on its own. */
  Signal: 3,
  /** The two halves of a police roof bar. */
  BeaconRed: 4,
  BeaconBlue: 5,
} as const;
export type LampKind = (typeof LampKind)[keyof typeof LampKind];

/** Which half of a roof bar is lit: none, the red or the blue one. */
export type BeaconState = 0 | 1 | 2;

const LAMP_NAMES: ReadonlyArray<readonly [RegExp, LampKind]> = [
  [/^lamp_head(_|$)/, LampKind.Head],
  [/^lamp_rear(_|$)/, LampKind.Rear],
  [/^lamp_signal(_|$)/, LampKind.Signal],
  [/^lamp_beacon_red(_|$)/, LampKind.BeaconRed],
  [/^lamp_beacon_blue(_|$)/, LampKind.BeaconBlue],
];

/** The lamp a part of an imported model is, by its name: `lamp_head_l`, `lamp_rear_r`, `lamp_signal_fl`, `lamp_beacon_red`, ... */
export function lampKindOf(partName: string): LampKind {
  const name = partName.toLowerCase().replace(/[\s.-]+/g, '_');
  return LAMP_NAMES.find(([pattern]) => pattern.test(name))?.[1] ?? LampKind.None;
}
