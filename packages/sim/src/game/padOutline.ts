/** Corners of a junction's slab round its node, in order. */
export type PadOutline = ReadonlyArray<{ x: number; z: number }>;

/** Room for rounding, so the quick look never rules out a point the full one lets in. */
const SLACK_M = 0.01;

interface Bounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}
const bounds = new WeakMap<PadOutline, Bounds>();

function boundsOf(outline: PadOutline): Bounds {
  let b = bounds.get(outline);
  if (!b) {
    const xs = outline.map((p) => p.x);
    const zs = outline.map((p) => p.z);
    b = { minX: Math.min(...xs) - SLACK_M, maxX: Math.max(...xs) + SLACK_M, minZ: Math.min(...zs) - SLACK_M, maxZ: Math.max(...zs) + SLACK_M };
    bounds.set(outline, b);
  }
  return b;
}

/** Whether (x, z), measured from the node, is on its slab. */
export function insideOutline(outline: PadOutline | undefined, x: number, z: number): boolean {
  if (!outline) return false;
  const b = boundsOf(outline);
  if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) return false;
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i];
    const q = outline[i + 1 < outline.length ? i + 1 : 0];
    if (!((q.x - p.x) * (z - p.z) - (q.z - p.z) * (x - p.x) >= 0)) return false;
  }
  return true;
}
