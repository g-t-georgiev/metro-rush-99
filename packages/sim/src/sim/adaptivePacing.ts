import type { DifficultyLevel } from '@metro/content';
import { clamp } from '../engine/math';

/**
 * Adaptive racing pacing & rubber-banding envelopes (PDF 06 Part 1.3).
 *
 * Close/visible rivals only vary realistic human-like traits (aggression,
 * cornering confidence, braking margin, shift/throttle timing) and strictly
 * preserve speed limits and tire physics. Stronger catch-up torque/grip boosts
 * engage only when an AI falls far behind AND out of player line of sight,
 * decaying smoothly back to 1.0 before returning into view.
 */

export interface AdaptivePacingInput {
  /** Player race distance minus AI race distance (m). Positive = AI is trailing behind player. */
  gapMeters: number;
  /** True when the AI car is within camera view radius and unoccluded by buildings. */
  visibleToPlayer: boolean;
  /** How rivals drive on the difficulty chosen. */
  pace: DifficultyLevel['rivals'];
  /** Current AI vehicle speed (m/s), used to compute time-gap envelope alongside distance. */
  referenceSpeedMs?: number;
}

export interface AdaptivePacingModifiers {
  /** Scalar >= 0.8 on overtaking urgency and lane-change commit rate. */
  aggressionScale: number;
  /** Cornering lateral-G confidence in [0.85, 1.05] used in v = sqrt(mu * g * R). */
  corneringConfidence: number;
  /** Braking margin (>1 brakes earlier, <1 trails brakes deeper into corners). */
  brakingMargin: number;
  /** Throttle/upshift pace scalar in [0.84, 1.0]; never >1.0 while visible. */
  shiftThrottleScale: number;
  /** Torque boost strictly 1.0 when visible; ramps up when far behind out-of-sight. */
  hiddenEngineBoost: number;
  /** Lateral grip boost strictly 1.0 when visible; ramps up when far behind out-of-sight. */
  hiddenGripBoost: number;
  /** Target top-speed multiplier (< 1 slows runaway leaders politely; <= 1.0 while visible). */
  topSpeedScale: number;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-4, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function computeAdaptivePacing(input: AdaptivePacingInput): AdaptivePacingModifiers {
  const { pace } = input;
  const refSpeed = Math.max(12, input.referenceSpeedMs ?? 24);
  // Combine spatial gap with time gap (converted back to effective meters at reference speed)
  // so slow corners and high-speed straights share consistent competitive envelopes.
  const timeGapSec = input.gapMeters / refSpeed;
  const effectiveGap = input.gapMeters * 0.7 + (timeGapSec * 25) * 0.3;

  const neutralBandM = pace.levelM;

  let aggressionScale = pace.aggression;
  let corneringConfidence = pace.cornering;
  let brakingMargin = pace.braking;
  let shiftThrottleScale = pace.throttle;
  let topSpeedScale = 1.0;

  if (effectiveGap > neutralBandM) {
    // Trailing behind the player: subtly sharpen cornering commitment, late braking & overtaking aggression.
    const behindT = smoothstep(neutralBandM, pace.behindFullM, effectiveGap);
    aggressionScale = clamp(aggressionScale + behindT * 0.24, 0.8, 1.32);
    corneringConfidence = clamp(corneringConfidence + behindT * pace.corneringSpread, 0.85, 1.05);
    brakingMargin = clamp(brakingMargin - behindT * 0.08, 0.9, 1.12);
    shiftThrottleScale = clamp(shiftThrottleScale + behindT * (1.0 - shiftThrottleScale), 0.85, 1.0);
  } else if (effectiveGap < -neutralBandM) {
    // Ahead of the player: subtly ease shift timing, earlier braking safety margin, lower aggression.
    const aheadT = smoothstep(neutralBandM, pace.aheadFullM, -effectiveGap);
    aggressionScale = clamp(aggressionScale - aheadT * 0.14, 0.78, 1.2);
    corneringConfidence = clamp(corneringConfidence - aheadT * pace.corneringSpread, 0.84, 1.04);
    brakingMargin = clamp(brakingMargin + aheadT * 0.08, 0.92, 1.14);
    shiftThrottleScale = clamp(shiftThrottleScale - aheadT * pace.throttleEase, 0.82, 1.0);
    if (!input.visibleToPlayer && -effectiveGap > 110) {
      const hiddenSlow = smoothstep(110, 260, -effectiveGap);
      topSpeedScale = clamp(1.0 - hiddenSlow * pace.hidden.slowDown, 0.84, 1.0);
    }
  }

  // Strictly enforce zero artificial engine/grip boosts while visible to the player.
  let hiddenEngineBoost = 1.0;
  let hiddenGripBoost = 1.0;
  if (!input.visibleToPlayer && effectiveGap > 90) {
    const outOfSightT = smoothstep(90, 260, effectiveGap);
    hiddenEngineBoost = 1.0 + outOfSightT * pace.hidden.engine;
    hiddenGripBoost = 1.0 + outOfSightT * pace.hidden.grip;
    topSpeedScale = 1.0 + outOfSightT * pace.hidden.topSpeed;
  }

  return {
    aggressionScale,
    corneringConfidence,
    brakingMargin,
    shiftThrottleScale,
    hiddenEngineBoost,
    hiddenGripBoost,
    topSpeedScale,
  };
}
