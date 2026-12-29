/*
 * Straight strips of road leave a gap on the outer side of a bend and between
 * the arms of a junction. A round cap at the join closes it. Only the part no
 * strip covers is drawn: a cap under the strips would lie a millimeter below
 * their lines, and from afar show through them.
 */

type P2 = readonly [x: number, z: number];

/** A strip of road: where it begins as seen from the cap's middle, which way it runs (a length of 1), its size. */
export interface CapStrip {
  x: number;
  z: number;
  ux: number;
  uz: number;
  halfWidth: number;
  length: number;
}

/** The cap reaches this far under a strip, so that no crack shows between them, m. */
const UNDER_M = 0.05;
const SIDES = 24;

/** The part of an outline without dents where `side` is not negative, and the rest. */
function split(poly: readonly P2[], side: (p: P2) => number): { inside: P2[]; outside: P2[] } {
  const inside: P2[] = [];
  const outside: P2[] = [];
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length];
    const [a, b] = [side(p), side(q)];
    if (a >= 0) inside.push(p);
    if (a <= 0) outside.push(p);
    if ((a > 0 && b < 0) || (a < 0 && b > 0)) {
      const t = a / (a - b);
      const cut: P2 = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
      inside.push(cut);
      outside.push(cut);
    }
  });
  return { inside, outside };
}

const areaOf = (poly: readonly P2[]): number => Math.abs(poly.reduce((sum, [x, z], i) => sum + x * poly[(i + 1) % poly.length][1] - z * poly[(i + 1) % poly.length][0], 0)) / 2;

/** What strips leave uncovered of a round cap at (0, 0), as triangles. */
export function capFacets(radius: number, strips: readonly CapStrip[]): [P2, P2, P2][] {
  let pieces: P2[][] = [
    Array.from({ length: SIDES }, (_, i): P2 => [Math.cos((i / SIDES) * Math.PI * 2) * radius, Math.sin((i / SIDES) * Math.PI * 2) * radius]),
  ];
  for (const { x: x0, z: z0, ux, uz, halfWidth, length } of strips) {
    const w = halfWidth - UNDER_M;
    const along = ([x, z]: P2) => (x - x0) * ux + (z - z0) * uz;
    const aside = ([x, z]: P2) => (x - x0) * uz - (z - z0) * ux;
    const edges = [along, (p: P2) => length - along(p), (p: P2) => w - aside(p), (p: P2) => w + aside(p)];
    pieces = pieces.flatMap((piece) => {
      const left: P2[][] = [];
      let rest = piece;
      for (const edge of edges) {
        const { inside, outside } = split(rest, edge);
        left.push(outside);
        rest = inside;
      }
      return left.filter((p) => p.length > 2 && areaOf(p) > 0.001);
    });
  }
  // What is only the overlap closes no gap.
  const covered = (piece: readonly P2[]): boolean =>
    strips.some(({ x: x0, z: z0, ux, uz, halfWidth, length }) =>
      piece.every(([x, z]) => {
        const along = (x - x0) * ux + (z - z0) * uz;
        return along > -1e-6 && along < length + 1e-6 && Math.abs((x - x0) * uz - (z - z0) * ux) < halfWidth + 1e-6;
      }),
    );
  return pieces.filter((p) => !covered(p)).flatMap((p) => p.slice(2).map((_, i): [P2, P2, P2] => [p[0], p[i + 1], p[i + 2]]));
}
