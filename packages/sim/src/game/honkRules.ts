import { STREET_RULES } from './content/streetRules';
import { clamp } from '../engine/math';

/*
 * When civilian drivers lean on the horn: someone parked in their way, being
 * stuck behind a car on a green light, or getting rammed. Pure functions so
 * the AI and tests agree; the sound itself is AudioEngine.playHorn.
 */

/** Why a car is held up this step, if it is. */
export type BlockReason = 'oncoming' | 'player' | 'traffic' | null;

/** Seconds of being held up before honking: oncoming danger reacts near-instantly, player gets quick notice, traffic waits. */
export const HONK_DELAY_SEC: Record<Exclude<BlockReason, null>, number> = {
  oncoming: STREET_RULES.horn.oncomingSec,
  player: STREET_RULES.horn.playerSec,
  traffic: STREET_RULES.horn.queueSec,
};
/** A driver who just honked waits this long before honking again. */
export const HONK_COOLDOWN_SEC = STREET_RULES.horn.restSec;
/** Horns further than this from the player are not played. */
export const HONK_HEAR_RADIUS_M = STREET_RULES.horn.heardM;

export interface HonkState {
  /** How long the current hold-up has lasted. */
  blockedSec: number;
  blockedBy: BlockReason;
  cooldown: number;
  /** Per-car PRNG state so stopped cars never honk in lockstep. */
  jitter: number;
}

export function createHonkState(): HonkState {
  return { blockedSec: 0, blockedBy: null, cooldown: 0, jitter: 0 };
}

function nextHonkRand(state: HonkState, entitySeed: number): number {
  const base = state.jitter !== 0 ? state.jitter : ((entitySeed * 2654435761) >>> 0) || 1;
  const next = (Math.imul(base, 1664525) + 1013904223) >>> 0;
  state.jitter = next;
  return (next >>> 8) / 16777216;
}

/**
 * Advance one step. Returns true when the driver honks now: held up long
 * enough for the reason, or `rammed` this step, and not honked recently.
 * `queuePos` (0 = front car at light, 1+ = further back in line) makes cars
 * further back in a green-light jam honk sooner and more erratically.
 * `patience` stretches the wait behind the player or a queue, not a warning.
 */
export function stepHonk(
  state: HonkState,
  blockedBy: BlockReason,
  rammed: boolean,
  dt: number,
  queuePos = 0,
  entitySeed = 0,
  patience = 1,
): boolean {
  state.cooldown = Math.max(0, state.cooldown - dt);
  if (blockedBy !== state.blockedBy) {
    state.blockedBy = blockedBy;
    state.blockedSec = 0;
  }
  if (blockedBy) state.blockedSec += dt;

  const hasVariance = entitySeed !== 0 || queuePos > 0;
  let threshold = blockedBy ? HONK_DELAY_SEC[blockedBy] : 0;
  if (blockedBy === 'traffic' && hasVariance) {
    const unit = ((Math.imul((state.jitter || entitySeed || 1) + queuePos * 97, 2654435761) >>> 8) & 0xffff) / 65536;
    // Lead car waits ~6.5-8.5s; 2nd+ cars in line grow impatient sooner (~1.8-4.5s).
    const baseDelay = Math.max(1.8, 6.4 - queuePos * 1.45);
    threshold = baseDelay + unit * 2.4;
  } else if (blockedBy === 'oncoming' && hasVariance) {
    const unit = ((Math.imul(state.jitter || entitySeed || 1, 2654435761) >>> 8) & 0xffff) / 65536;
    threshold = 0.1 + unit * 0.1;
  } else if (blockedBy === 'player' && hasVariance) {
    const unit = ((Math.imul(state.jitter || entitySeed || 1, 2654435761) >>> 8) & 0xffff) / 65536;
    threshold = HONK_DELAY_SEC.player + unit * 0.45;
  }

  if (blockedBy !== 'oncoming') threshold *= patience;

  const fedUp = blockedBy !== null && state.blockedSec >= threshold;
  if ((fedUp || rammed) && state.cooldown === 0) {
    if (hasVariance) {
      const r = nextHonkRand(state, entitySeed);
      if (blockedBy === 'oncoming') {
        state.cooldown = 1.4 + r * 0.9;
      } else if (blockedBy === 'traffic') {
        const rearFactor = clamp(1 - queuePos * 0.16, 0.45, 1.15);
        state.cooldown = (3.4 + r * 4.2) * rearFactor;
      } else {
        state.cooldown = HONK_COOLDOWN_SEC * (0.75 + r * 0.6);
      }
    } else {
      state.cooldown = HONK_COOLDOWN_SEC;
    }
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
