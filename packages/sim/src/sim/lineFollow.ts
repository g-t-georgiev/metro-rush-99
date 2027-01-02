import { clamp, lerp } from '../engine/math';
import { RACER_TUNING } from '../game/content/racerTuning';
import { DEFAULT_MARGIN_M, type RibbonProjection, type TrackRibbon, type TrackRibbonSample, type TrackSpeedProfile } from './racingLine';

/*
 * Driving along a racing line: the point on it to steer for, and the speed
 * its profile allows there. `offLineM` is how far to the right of the line a
 * driver keeps, to pass or to have a lane of their own in a pack.
 */

const { line: LINE, standing: STANDING } = RACER_TUNING;

/** Who moves over is behind the place they go to by up to this, m. */
const MOVING_OVER_M = 3;
/** Off the line on purpose, a car stays on the asphalt. */
const ON_LINE_M = 0.3;

/** How far from the road's middle the line, moved over by `offLineM`, passes a sample. */
export function lateralAt(s: Readonly<TrackRibbonSample>, offLineM: number, roadOnly: boolean): number {
  const lo = -Math.max(0.25, s.leftBoundM - DEFAULT_MARGIN_M);
  const hi = Math.max(0.25, s.rightBoundM - DEFAULT_MARGIN_M);
  const own = roadOnly ? clamp(s.racingOffsetM, lo, hi) : s.racingOffsetM;
  if (Math.abs(offLineM) < ON_LINE_M) return own + offLineM;
  return clamp(own + offLineM, Math.min(lo, own), Math.max(hi, own));
}

/** How far ahead a driver aims, m: further the faster, and the further off the line they are. */
export function aimAheadM(speedMs: number, missM: number): number {
  return Math.max(LINE.aimMinM, speedMs * LINE.aimSec) + Math.abs(missM) * LINE.aimPerMissM;
}

/** The same for one among other cars: a slow one swings out as hard as it can, and who is just moving over aims no further for that. */
export function aimPastM(speedMs: number, missM: number): number {
  return aimAheadM(speedMs, Math.max(0, Math.abs(missM) - MOVING_OVER_M) * clamp((speedMs - STANDING.belowMs) / STANDING.belowMs, 0, 1));
}

/** Writes the place `aheadM` past the car's own along the line to `out`; returns whether that is beside the road. */
export function aimOnLine(ribbon: TrackRibbon, at: Readonly<RibbonProjection>, aheadM: number, offLineM: number, roadOnly: boolean, out: { x: number; z: number }): boolean {
  const { samples, closed } = ribbon;
  const n = samples.length;
  let i = at.sampleIndex;
  let left = aheadM + (at.s - samples[i].s);
  while (left > samples[i].segLenM && (closed || i < n - 1)) {
    left -= samples[i].segLenM;
    i = (i + 1) % n;
  }
  const a = samples[i];
  const b = samples[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
  const t = a.segLenM > 0 ? clamp(left / a.segLenM, 0, 1) : 0;
  const [wa, wb] = [lateralAt(a, offLineM, roadOnly), lateralAt(b, offLineM, roadOnly)];
  out.x = lerp(a.cx + a.nx * wa, b.cx + b.nx * wb, t);
  out.z = lerp(a.cz + a.nz * wa, b.cz + b.nz * wb, t);
  return wa > a.rightBoundM - DEFAULT_MARGIN_M || wa < DEFAULT_MARGIN_M - a.leftBoundM || wb > b.rightBoundM - DEFAULT_MARGIN_M || wb < DEFAULT_MARGIN_M - b.leftBoundM;
}

/** Points along the line as `aimOnLine` gives them, for one who asks for them further and further on: it goes on from the last one. */
export function alongLine(ribbon: TrackRibbon, at: Readonly<RibbonProjection>, offLineM: number): (aheadM: number, out: { x: number; z: number }) => boolean {
  const point = alongLineOver(ribbon, at);
  return (aheadM, out) => point(aheadM, offLineM, out);
}

/** The same for one who moves over on the way. */
export function alongLineOver(ribbon: TrackRibbon, at: Readonly<RibbonProjection>): (aheadM: number, offLineM: number, out: { x: number; z: number }) => boolean {
  const { samples, closed } = ribbon;
  const cursor = { ...at };
  let fromM = 0;
  return (aheadM, offLineM, out) => {
    if (aheadM < fromM) {
      Object.assign(cursor, at);
      fromM = 0;
    }
    for (;;) {
      const toNextM = samples[cursor.sampleIndex].s + samples[cursor.sampleIndex].segLenM - cursor.s;
      if (aheadM - fromM <= toNextM || (!closed && cursor.sampleIndex >= samples.length - 1)) break;
      cursor.sampleIndex = (cursor.sampleIndex + 1) % samples.length;
      cursor.s = samples[cursor.sampleIndex].s;
      fromM += toNextM;
    }
    return aimOnLine(ribbon, cursor, aheadM - fromM, offLineM, false, out);
  };
}

/** The speed the profile allows where the car will be once its driver has reacted. */
export function lineSpeed(ribbon: TrackRibbon, profile: TrackSpeedProfile, at: Readonly<RibbonProjection>, speedMs: number): number {
  const { samples, closed } = ribbon;
  const n = samples.length;
  let i = at.sampleIndex;
  let left = speedMs * LINE.reactSec + (at.s - samples[i].s);
  let slowest = Infinity;
  while (left > samples[i].segLenM && (closed || i < n - 1)) {
    left -= samples[i].segLenM;
    i = (i + 1) % n;
    slowest = Math.min(slowest, profile.targetSpeeds[i]);
  }
  const next = closed ? (i + 1) % n : Math.min(n - 1, i + 1);
  const t = samples[i].segLenM > 0 ? clamp(left / samples[i].segLenM, 0, 1) : 0;
  return Math.min(slowest, lerp(profile.targetSpeeds[i], profile.targetSpeeds[next], t));
}
