import { clamp } from '../engine/math';
import { SLIPSTREAM } from '../game/content/slipstream';
import { pullAt } from '../game/slipstream';
import { CORRIDOR_LANE_FRACTIONS, corridorFractionToOffset, TrackRibbonSample } from './racingLine';

/**
 * Dynamic obstacle lookahead, lateral lane corridor evaluation, overtaking blend,
 * and slipstream drafting fallback (PDF 06 Part 1.2).
 */

export interface DynamicObstacle {
  id: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  radius: number;
  headingRad: number;
  /** In a race as well (see `MovingCar`). */
  racing?: boolean;
}

export interface OvertakeEvalInput {
  selfId: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  headingRad: number;
  /** Desired lateral offset along the ribbon (e.g. optimal racing line or assigned pack lane). */
  preferredOffsetM: number;
  /** Current blended lateral offset (m). */
  currentOffsetM: number;
  /** Ribbon sample at the lookahead frame. */
  sample: TrackRibbonSample;
  /** Current desired cruise/corner target speed (m/s). */
  targetSpeedMs: number;
  /** Aggression in [0.25, 1.3]. */
  aggression: number;
  /** Dynamic cars (rivals, player, traffic, police) to scan. */
  obstacles: readonly Readonly<DynamicObstacle>[];
  /** Times the room they leave another car, behind it and beside it (1 if left out). */
  room?: number;
  /** How far over they go to close the inside of a bend, 0..1; by their aggression if left out. */
  defends?: number;
  /** How fast it moves over, m/s; by its aggression if left out. */
  sideMs?: number;
  /** Its place on the road is settled, as beside a car that stands there: it neither pulls out nor defends. */
  settled?: boolean;
  dt: number;
}

export interface OvertakeDecision {
  /** Next blended lateral offset inside [-leftBoundM + margin, +rightBoundM - margin]. */
  lateralOffsetM: number;
  /** Adjusted target speed accounting for traffic ahead / blocked corridors / slipstream draft. */
  targetSpeedMs: number;
  /** True while actively pulling out into another lateral corridor to pass. */
  overtaking: boolean;
  /** True while tucked cleanly in a slower lead vehicle's slipstream pocket. */
  drafting: boolean;
  /** True while subtly holding the inside apex line to defend against a trailing car. */
  defending: boolean;
  /** Times as fast it may count on going behind a moving car; the pull itself comes from `SlipstreamSystem`. */
  draftBoost: number;
}

const VEHICLE_MARGIN_M = 1.65;
/** Two cars side by side, middle to middle, and the air between them. */
const SIDE_BY_SIDE_M = 1.9;
const SIDE_AIR_M = 0.75;
const LEVEL_HEIGHT_DIFF_M = 2.5;
const MIN_GAP_M = 7.5;
const DRAFT_MIN_SPEED_MS = 11.5;
const CAR_LENGTH_M = 4.4;
/** A car ahead slower than this is parked, and is passed at walking pace or a little more. */
const PARKED_MS = 1;
const SQUEEZE_PAST_MS = 5;

/** Where a driver goes, m to the right of the road's middle, to close the inside of the bend at `sample` to one who comes up from behind; null where there is nobody to close it to. */
export function shutDoor(me: Pick<OvertakeEvalInput, 'selfId' | 'x' | 'y' | 'z' | 'vx' | 'vz' | 'preferredOffsetM' | 'sample' | 'obstacles'>, defends: number): number | null {
  const { sample, obstacles } = me;
  const curv = sample.curvatureSigned;
  if (defends <= 0 || Math.abs(curv) <= 0.006) return null;
  const selfSpeed = Math.hypot(me.vx, me.vz);
  const comes = obstacles.some((o) => {
    if (o.id === me.selfId || Math.abs(o.y - me.y) > LEVEL_HEIGHT_DIFF_M) return false;
    const [dx, dz] = [o.x - me.x, o.z - me.z];
    const along = dx * sample.tx + dz * sample.tz;
    return along <= -2 && along >= -24 && Math.abs(dx * sample.nx + dz * sample.nz) < 6.5 && o.vx * sample.tx + o.vz * sample.tz >= selfSpeed - 1.5;
  });
  if (!comes) return null;
  const minOff = -Math.max(0.25, sample.leftBoundM - VEHICLE_MARGIN_M);
  const maxOff = Math.max(0.25, sample.rightBoundM - VEHICLE_MARGIN_M);
  const inside = clamp(corridorFractionToOffset(sample, Math.sign(curv) * 0.42, VEHICLE_MARGIN_M), minOff, maxOff);
  return lerpSafe(clamp(me.preferredOffsetM, minOff, maxOff), inside, defends);
}

export function evaluateRibbonOvertake(input: OvertakeEvalInput): OvertakeDecision {
  const { sample, obstacles, selfId } = input;
  const minOff = -Math.max(0.25, sample.leftBoundM - VEHICLE_MARGIN_M);
  const maxOff = Math.max(0.25, sample.rightBoundM - VEHICLE_MARGIN_M);
  const selfSpeed = Math.hypot(input.vx, input.vz);
  const room = input.room ?? 1;
  const defends = input.defends ?? clamp(0.65 * input.aggression, 0.35, 0.85);
  const minGapM = MIN_GAP_M * room;
  const lookAheadM = 16 + selfSpeed * 1.45;
  let preferred = clamp(input.preferredOffsetM, minOff, maxOff);

  const tx = sample.tx;
  const tz = sample.tz;
  const nx = sample.nx;
  const nz = sample.nz;
  const curv = sample.curvatureSigned;

  // Defensive inside-line positioning when a fast rival/player closes from behind into a corner.
  const shut = input.settled ? null : shutDoor(input, defends);
  let defending = shut !== null;
  if (shut !== null) preferred = clamp(shut, minOff, maxOff);

  const isCorridorBlocked = (
    candOffset: number,
  ): { blocked: boolean; minAlong: number; blockerSpeed: number; closing: number; count: number } => {
    let blocked = false;
    let minAlong = Infinity;
    let blockerSpeed = input.targetSpeedMs;
    let bestClosing = 0;
    let count = 0;

    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      if (o.id === selfId) continue;
      if (Math.abs(o.y - input.y) > LEVEL_HEIGHT_DIFF_M) continue;

      const dx = o.x - input.x;
      const dz = o.z - input.z;
      const along = dx * tx + dz * tz;
      if (along < -2.5 || along > lookAheadM) continue;

      // Predict both obstacle & car slightly ahead (0.45s) along longitudinal closing motion.
      const obsSpeedAlong = o.vx * tx + o.vz * tz;
      const closing = selfSpeed - obsSpeedAlong;
      const relX = o.x + o.vx * 0.45 - sample.cx;
      const relZ = o.z + o.vz * 0.45 - sample.cz;
      const obsOffset = relX * nx + relZ * nz;
      const clearance = SIDE_BY_SIDE_M + SIDE_AIR_M * room + Math.max(0, o.radius - 1.5);

      if (Math.abs(obsOffset - candOffset) < clearance) {
        if (along < 0 && closing <= 0) continue; // already beside/behind and pulling away
        count++;
        if (along > 0 && (closing > -2.5 || along < 14)) {
          blocked = true;
          if (along < minAlong) {
            minAlong = along;
            blockerSpeed = Math.max(0, obsSpeedAlong);
            bestClosing = closing;
          }
        }
      }
    }
    return { blocked, minAlong, blockerSpeed, closing: bestClosing, count };
  };

  // Evaluate preferred racing/defensive line first.
  const checkOffset = isCorridorBlocked(preferred);
  let targetOffset = preferred;
  let overtaking = false;
  let drafting = false;
  let draftBoost = 1.0;
  let targetSpeedMs = input.targetSpeedMs;

  if (!input.settled && checkOffset.blocked && (checkOffset.blockerSpeed < input.targetSpeedMs - 0.8 || checkOffset.minAlong < 2 * minGapM)) {
    // Multi-car overtake scoring across every lateral corridor on the ribbon.
    let bestCandidate = preferred;
    let bestScore = -Infinity;
    let foundOpen = false;

    for (let k = 0; k < CORRIDOR_LANE_FRACTIONS.length; k++) {
      const cand = clamp(corridorFractionToOffset(sample, CORRIDOR_LANE_FRACTIONS[k], VEHICLE_MARGIN_M), minOff, maxOff);
      const res = isCorridorBlocked(cand);
      const distFromPref = Math.abs(cand - preferred);
      const distFromCurr = Math.abs(cand - input.currentOffsetM);
      // Slight bonus for taking the inside lane of an upcoming turn.
      const insideBonus = Math.abs(curv) > 0.004 && Math.sign(cand) === Math.sign(curv) ? 6.0 : 0;

      if (!res.blocked) {
        foundOpen = true;
        const score = 120 - distFromPref * 2.1 - distFromCurr * 0.85 + insideBonus;
        if (score > bestScore) {
          bestScore = score;
          bestCandidate = cand;
        }
      } else if (!foundOpen) {
        // Multi-car fallback scoring: pick the lane with the furthest blocker and fewest cars ahead.
        const headwayScore = Math.min(lookAheadM, res.minAlong) * 1.4 - res.count * 12;
        const score = headwayScore - distFromPref * 1.6 - distFromCurr * 0.5 + insideBonus;
        if (score > bestScore) {
          bestScore = score;
          bestCandidate = cand;
        }
      }
    }

    if (foundOpen) {
      targetOffset = bestCandidate;
      overtaking = Math.abs(targetOffset - preferred) > 0.6;
      defending = false;
    } else {
      // All corridors congested: follow the best scored lane safely and engage slipstream drafting.
      targetOffset = bestCandidate;
      const along = checkOffset.minAlong;
      if (along < minGapM + 12) {
        const gapFrac = clamp((along - minGapM) / 14, 0, 1);
        const follow = lerpSafe(checkOffset.blockerSpeed * 0.9, checkOffset.blockerSpeed + 1.5, gapFrac);
        // Behind a parked car (a racer who has finished, say) waiting would last for ever: edge past it.
        targetSpeedMs = Math.min(targetSpeedMs, checkOffset.blockerSpeed < PARKED_MS ? Math.max(follow, SQUEEZE_PAST_MS) : follow);
      }
      if (checkOffset.blockerSpeed >= DRAFT_MIN_SPEED_MS && along >= 4 && along <= 30) {
        drafting = true;
        // What the pull there will add (SlipstreamSystem gives it), counted from the other car's tail.
        draftBoost = 1 + SLIPSTREAM.topSpeed * pullAt(along - CAR_LENGTH_M, SLIPSTREAM.pocket);
        targetSpeedMs = Math.min(targetSpeedMs * draftBoost, checkOffset.blockerSpeed + 3.0);
      }
    }
  }

  const blendRate = input.sideMs ?? (overtaking ? 5.2 : defending ? 3.8 : 3.2) * clamp(input.aggression, 0.65, 1.3);
  const maxStep = blendRate * input.dt;
  const diff = clamp(targetOffset - input.currentOffsetM, -maxStep, maxStep);
  const lateralOffsetM = clamp(input.currentOffsetM + diff, minOff, maxOff);

  return {
    lateralOffsetM,
    targetSpeedMs,
    overtaking,
    drafting,
    defending,
    draftBoost,
  };
}

function lerpSafe(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
