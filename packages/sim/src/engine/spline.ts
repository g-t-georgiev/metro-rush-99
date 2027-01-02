/*
 * A smooth curve through control points: a centripetal Catmull-Rom spline. It
 * goes through every point and never loops or overshoots between two that are
 * close together. Everything that draws, drives or checks such a way samples it
 * here, so that they all mean the same curve.
 */

export interface SplinePoint {
  x: number;
  y: number;
  z: number;
  /** Full width there, m. */
  widthM: number;
}

/** Points nearer together than this are one, m. */
const SAME_M = 0.01;

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** The point past the end of a curve that has it run straight on there. */
const beyond = (end: Readonly<SplinePoint>, before: Readonly<SplinePoint>): SplinePoint => ({ ...end, x: 2 * end.x - before.x, z: 2 * end.z - before.z });

/** How far apart two points are for the curve: the root of their distance, which is what makes it centripetal. */
const knot = (a: Readonly<SplinePoint>, b: Readonly<SplinePoint>): number => Math.sqrt(Math.hypot(b.x - a.x, b.z - a.z));

/** One coordinate between p1 (at `t1`) and p2 (at `t2`). */
function between(p0: number, p1: number, p2: number, p3: number, t1: number, t2: number, t3: number, t: number): number {
  const a1 = mix(p0, p1, t / t1);
  const a2 = mix(p1, p2, (t - t1) / (t2 - t1));
  const a3 = mix(p2, p3, (t - t2) / (t3 - t2));
  return mix(mix(a1, a2, t / t2), mix(a2, a3, (t - t1) / (t3 - t1)), (t - t1) / (t2 - t1));
}

/**
 * The curve through `points` in pieces no longer than about `stepM`, with each control point among them. Height and
 * width go evenly from one control point to the next, so neither is ever more or less than what was set.
 */
export function sampleSpline(points: readonly Readonly<SplinePoint>[], stepM: number): SplinePoint[] {
  const through = points.filter((p, i) => i === 0 || Math.hypot(p.x - points[i - 1].x, p.z - points[i - 1].z) > SAME_M);
  const last = through.length - 1;
  if (last < 1) return through.map((p) => ({ ...p }));
  const out: SplinePoint[] = [{ ...through[0] }];
  for (let i = 0; i < last; i++) {
    const [p1, p2] = [through[i], through[i + 1]];
    const p0 = i > 0 ? through[i - 1] : beyond(p1, p2);
    const p3 = i + 2 <= last ? through[i + 2] : beyond(p2, p1);
    const t1 = knot(p0, p1);
    const t2 = t1 + knot(p1, p2);
    const t3 = t2 + knot(p2, p3);
    const pieces = Math.max(1, Math.ceil(Math.hypot(p2.x - p1.x, p2.z - p1.z) / stepM));
    for (let k = 1; k < pieces; k++) {
      const share = k / pieces;
      const t = mix(t1, t2, share);
      out.push({
        x: between(p0.x, p1.x, p2.x, p3.x, t1, t2, t3, t),
        y: mix(p1.y, p2.y, share),
        z: between(p0.z, p1.z, p2.z, p3.z, t1, t2, t3, t),
        widthM: mix(p1.widthM, p2.widthM, share),
      });
    }
    out.push({ ...p2 });
  }
  return out;
}
