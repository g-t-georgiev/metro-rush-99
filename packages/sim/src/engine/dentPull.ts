import { clamp } from './math';

/** How a car with a dented side pulls to it (`pull` in the damage handling content). */
export interface DentPull {
  fromDent: number;
  fullDent: number;
  steer: number;
  fromMs: number;
  fullMs: number;
}

/**
 * How far the dents turn the wheel by themselves, in shares of full lock,
 * left is positive as in the driver's input. Worked out from the dents alone
 * (front, rear, left, right), so whoever knows those, the server too, gets
 * the same.
 */
export function dentSteer(dents: readonly [number, number, number, number], speedMs: number, pull: Readonly<DentPull>): number {
  const side = dents[2] - dents[3];
  const dented = clamp((Math.abs(side) - pull.fromDent) / (pull.fullDent - pull.fromDent), 0, 1);
  if (dented === 0) return 0;
  return Math.sign(side) * dented * pull.steer * clamp((Math.abs(speedMs) - pull.fromMs) / (pull.fullMs - pull.fromMs), 0, 1);
}
