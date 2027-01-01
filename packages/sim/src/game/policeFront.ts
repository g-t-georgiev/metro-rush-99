import type { PoliceTuning } from '@metro/content';
import { inTeamFrame, type TeamFrame } from './policeTactics';

/**
 * What a cop does that comes at the player from the front: still on its way there; across the street, broadside;
 * braking in its lane; or straight into the player.
 */
export type FrontMove = 'none' | 'come' | 'swing' | 'hold' | 'ram';

/** Where a car is that comes the other way, in the player's frame, how fast it comes, and for how long until they meet. */
export interface Meeting {
  alongM: number;
  rightM: number;
  ownMs: number;
  meetSec: number;
}

/** The meeting with a car at (`x`, `z`) that moves by (`vx`, `vz`); null if it is not ahead or does not come the player's way. */
export function meetingWith(f: Readonly<TeamFrame>, x: number, z: number, vx: number, vz: number, front: Readonly<PoliceTuning['front']>): Meeting | null {
  const { alongM, rightM } = inTeamFrame(f, x, z);
  const ownMs = -(vx * f.dirX + vz * f.dirZ);
  if (alongM <= 0 || alongM > front.fromM || ownMs < front.leastMs) return null;
  // Far off, a small turn of the player's nose moves their line by meters.
  if (Math.abs(rightM) > front.sideM + alongM * front.sidePerM) return null;
  // Mostly toward them, not across.
  if (Math.abs(vz * f.dirX - vx * f.dirZ) > ownMs) return null;
  return { alongM, rightM, ownMs, meetSec: alongM / Math.max(1, f.speedMs + ownMs) };
}

/** From how long before the player gets there a cop may stand across their street, s: earlier for a fast one, who needs longer to stop. */
export function swingFromSec(playerMs: number, front: Readonly<PoliceTuning['front']>): number {
  return front.readySec + front.earlySec + front.fastSecPerMs * Math.max(0, playerMs - front.fastMs);
}

/** How long the player has left once a car that brakes now stands across their street, s; under 0 it would not get there in time. */
export function secLeftAfterSwing(m: Readonly<Meeting>, playerMs: number, front: Readonly<PoliceTuning['front']>): number {
  const over = Math.max(0, m.ownMs - front.swingMs);
  const brakeSec = over / front.brakeMs2;
  const brakeM = (m.ownMs + front.swingMs) * 0.5 * brakeSec;
  return (m.alongM - brakeM) / Math.max(1, playerMs) - brakeSec - front.turnSec;
}
