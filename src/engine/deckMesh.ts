import type { DeckRailSpan } from '@metro/sim/game/roadDecks';
import { type DeckRibbon, ribbonPoint } from '@metro/sim/game/deckRibbon';
import { createBuilder, MeshData } from './mesh';
import type { Vec3 } from '@metro/sim/engine/math';

/** The road texture repeats every this many metres, and the concrete of the sides every this many. */
const ROAD_TILE_M = 20;
const SIDE_TILE_M = 8;
const WHITE: [number, number, number] = [1, 1, 1];

export interface DeckMeshOptions {
  thicknessM: number;
  railHeightM: number;
  railWidthM: number;
  /** Whether the rail on a side (-1 left, 1 right) goes on past the road's start (0) or end (1). */
  railGoesOn: (side: -1 | 1, end: 0 | 1) => boolean;
}

/**
 * A raised road drawn in its own shape: `top` is the road surface, `body` the
 * underside, sides and rails. Positions are relative to (originX, 0, originZ).
 * Its corners are the next road's, so a run of them has no seams.
 */
export function createRibbonDeckMeshes(ribbon: DeckRibbon, spans: readonly DeckRailSpan[], originX: number, originZ: number, options: DeckMeshOptions): { top: MeshData; body: MeshData } {
  const { thicknessM, railHeightM, railWidthM, railGoesOn } = options;
  const top = createBuilder();
  const body = createBuilder();
  const at = (side: -1 | 0 | 1, t: number, up = 0, insetM = 0): Vec3 => {
    const p = ribbonPoint(ribbon, side, t, insetM);
    return { x: p.x - originX, y: p.y + up, z: p.z - originZ };
  };
  const runM = (t: number) => ribbon.runFromM + (ribbon.runToM - ribbon.runFromM) * t;

  /** Four corners in order; the side it is seen from is the one `towards` points to. */
  const face = (into: typeof top, corners: readonly [Vec3, Vec3, Vec3, Vec3], towards: Vec3, uv: readonly number[]): void => {
    const [p, q, , s] = corners;
    const [ax, ay, az, bx, by, bz] = [q.x - p.x, q.y - p.y, q.z - p.z, s.x - p.x, s.y - p.y, s.z - p.z];
    const n = { x: ay * bz - az * by, y: az * bx - ax * bz, z: ax * by - ay * bx };
    const size = Math.hypot(n.x, n.y, n.z);
    if (size < 1e-6) return;
    const front = n.x * towards.x + n.y * towards.y + n.z * towards.z > 0;
    const k = (front ? 1 : -1) / size;
    const order = front ? [0, 1, 2, 3] : [0, 3, 2, 1];
    const first = into.uv.length;
    into.addQuad(corners[order[0]], corners[order[1]], corners[order[2]], corners[order[3]], { x: n.x * k, y: n.y * k, z: n.z * k }, WHITE);
    order.forEach((from, i) => {
      into.uv[first + i * 2] = uv[from * 2];
      into.uv[first + i * 2 + 1] = uv[from * 2 + 1];
    });
  };

  const up = { x: 0, y: 1, z: 0 };
  const down = { x: 0, y: -1, z: 0 };
  const outOf = (side: -1 | 1): Vec3 => ({ x: ribbon.rx * side, y: 0, z: ribbon.rz * side });
  const { sections } = ribbon;
  for (let i = 1; i < sections.length; i++) {
    const [t0, t1] = [sections[i - 1].t, sections[i].t];
    // The markings run on from road to road; read against the way it goes, as on the streets.
    const [v0, v1] = [-runM(t0) / ROAD_TILE_M, -runM(t1) / ROAD_TILE_M];
    face(top, [at(-1, t1), at(0, t1), at(0, t0), at(-1, t0)], up, [0, v1, 0.5, v1, 0.5, v0, 0, v0]);
    face(top, [at(0, t1), at(1, t1), at(1, t0), at(0, t0)], up, [0.5, v1, 1, v1, 1, v0, 0.5, v0]);
    const long = Math.max(0.05, ((t1 - t0) * ribbon.length) / SIDE_TILE_M);
    face(body, [at(-1, t0, -thicknessM), at(1, t0, -thicknessM), at(1, t1, -thicknessM), at(-1, t1, -thicknessM)], down, [0, 0, 1, 0, 1, long, 0, long]);
    for (const side of [-1, 1] as const) {
      face(body, [at(side, t0, -thicknessM), at(side, t1, -thicknessM), at(side, t1), at(side, t0)], outOf(side), [0, 0, long, 0, long, 1, 0, 1]);
    }
  }

  for (const side of [-1, 1] as const) {
    const stands = (span: DeckRailSpan | undefined) => span !== undefined && (side < 0 ? span.left : span.right);
    spans.forEach((span, i) => {
      if (!stands(span)) return;
      const { t0, t1 } = span;
      const long = Math.max(0.05, ((t1 - t0) * ribbon.length) / SIDE_TILE_M);
      const wall = [0, 0, long, 0, long, 1, 0, 1];
      const inner = (t: number, height: number) => at(side, t, height, railWidthM);
      face(body, [at(side, t0), at(side, t1), at(side, t1, railHeightM), at(side, t0, railHeightM)], outOf(side), wall);
      face(body, [inner(t0, 0), inner(t1, 0), inner(t1, railHeightM), inner(t0, railHeightM)], outOf(-side as 1 | -1), wall);
      face(body, [at(side, t0, railHeightM), at(side, t1, railHeightM), inner(t1, railHeightM), inner(t0, railHeightM)], up, [0, 0, 0, long, 1, long, 1, 0]);
      const cap = (t: number, way: number) => face(body, [at(side, t), inner(t, 0), inner(t, railHeightM), at(side, t, railHeightM)], { x: ribbon.ux * way, y: 0, z: ribbon.uz * way }, [0, 0, 1, 0, 1, 1, 0, 1]);
      if (i === 0 ? !railGoesOn(side, 0) : !stands(spans[i - 1])) cap(t0, -1);
      if (i === spans.length - 1 ? !railGoesOn(side, 1) : !stands(spans[i + 1])) cap(t1, 1);
    });
  }
  return { top: top.build(), body: body.build() };
}
