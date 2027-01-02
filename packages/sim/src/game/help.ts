import type { CatchUpHelp } from '@metro/content';
import { clamp } from '../engine/math';

/** What a driver's car is good for just now, times what it is by itself. */
export interface Help {
  readonly engine: number;
  readonly grip: number;
  readonly topSpeed: number;
}

export const NO_HELP: Help = { engine: 1, grip: 1, topSpeed: 1 };

/**
 * The one rule by which any driver's car is better than it is: only while the
 * driver is far behind the player, and only while the player cannot see them. It
 * grows with the distance and is gone the moment they come into view. How much
 * there is for each kind of driver is `help` in the difficulty's file.
 */
export function helpFor(rule: Readonly<CatchUpHelp>, behindM: number, seen: () => boolean): Help {
  if (behindM <= rule.fromM || seen()) return NO_HELP;
  const t = clamp((behindM - rule.fromM) / (rule.fullM - rule.fromM), 0, 1);
  const share = t * t * (3 - 2 * t);
  return { engine: 1 + share * rule.engine, grip: 1 + share * rule.grip, topSpeed: 1 + share * rule.topSpeed };
}
