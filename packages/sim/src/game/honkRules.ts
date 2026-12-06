import { clamp } from '../engine/math';

/*
 * When civilian drivers lean on the horn: someone parked in their way, being
 * stuck behind a car on a green light, or getting rammed. Pure functions so
 * the AI and tests agree; the sound itself is AudioEngine.playHorn.
 */

/** Why a car is held up this step, if it is. */
export type BlockReason = 'player' | 'traffic' | null;

/** Seconds of being held up before honking: the player in the way gets honked at quickly. */
export const HONK_DELAY_SEC: Record<Exclude<BlockReason, null>, number> = { player: 0.8, traffic: 4 };
/** A driver who just honked waits this long before honking again. */
export const HONK_COOLDOWN_SEC = 4;
/** Horns further than this from the player are not played. */
export const HONK_HEAR_RADIUS_M = 70;

export interface HonkState {
  /** How long the current hold-up has lasted. */
  blockedSec: number;
  blockedBy: BlockReason;
  cooldown: number;
}

export function createHonkState(): HonkState {
  return { blockedSec: 0, blockedBy: null, cooldown: 0 };
}

/**
 * Advance one step. Returns true when the driver honks now: held up long
 * enough for the reason, or `rammed` this step, and not honked recently.
 */
export function stepHonk(state: HonkState, blockedBy: BlockReason, rammed: boolean, dt: number): boolean {
  state.cooldown = Math.max(0, state.cooldown - dt);
  if (blockedBy !== state.blockedBy) {
    state.blockedBy = blockedBy;
    state.blockedSec = 0;
  }
  if (blockedBy) state.blockedSec += dt;
  const fedUp = blockedBy !== null && state.blockedSec >= HONK_DELAY_SEC[blockedBy];
  if ((fedUp || rammed) && state.cooldown === 0) {
    state.cooldown = HONK_COOLDOWN_SEC;
    state.blockedSec = 0;
    return true;
  }
  return false;
}

/** Loudness 0..1 of a horn `distance` metres from the player (quiet well before it drops out). */
export function honkVolume(distance: number): number {
  const t = clamp(1 - distance / HONK_HEAR_RADIUS_M, 0, 1);
  return t * t;
}

/**
 * Stereo position -1 (left) .. 1 (right) of a horn at (x, z) for a listener at
 * (lx, lz) looking along the ground direction (fx, fz).
 */
export function honkPan(lx: number, lz: number, fx: number, fz: number, x: number, z: number): number {
  const dx = x - lx;
  const dz = z - lz;
  const d = Math.hypot(dx, dz);
  const fl = Math.hypot(fx, fz);
  if (d < 1e-3 || fl < 1e-6) return 0;
  // With y up, the listener's right is (-fz, fx).
  return clamp((dx * -fz + dz * fx) / (d * fl), -1, 1);
}
