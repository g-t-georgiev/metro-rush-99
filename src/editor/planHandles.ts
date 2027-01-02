import { type PlanView, worldToScreen } from './viewport';

/* Points on the plan that can be dragged, and the bands drawn through them. */

/** How big a handle is, in screen pixels. */
export const HANDLE_PX = 9;
/** Two clicks on one spot within this long finish a road or outline. */
export const DOUBLE_CLICK_MS = 400;

/** Which point handle (or side middle, `mid`) is under (x, z), within a few pixels. */
export function handleAt(h: { corners: Array<[number, number]>; mids: Array<[number, number]> }, w: { x: number; z: number }, pxPerM: number): { k: number; mid: boolean } | null {
  const r = HANDLE_PX / pxPerM;
  const k = h.corners.findIndex(([x, z]) => Math.hypot(x - w.x, z - w.z) <= r);
  if (k >= 0) return { k, mid: false };
  const m = h.mids.findIndex(([x, z]) => Math.hypot(x - w.x, z - w.z) <= r * 0.8);
  return m >= 0 ? { k: m, mid: true } : null;
}

/** Square handles on the points, small round ones on each side's middle; a raised point shows its height. */
export function drawHandles(
  ctx: CanvasRenderingContext2D,
  view: PlanView,
  h: { corners: Array<[number, number]>; mids: Array<[number, number]> },
  heights?: number[],
): void {
  ctx.lineWidth = 1.5;
  for (const [x, z] of h.mids) {
    const c = worldToScreen(view, x, z);
    ctx.fillStyle = 'rgba(15,23,42,0.85)';
    ctx.strokeStyle = '#f59e0b';
    ctx.beginPath();
    ctx.arc(c.x, c.y, HANDLE_PX * 0.45, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.font = '700 11px "JetBrains Mono", monospace';
  h.corners.forEach(([x, z], i) => {
    const c = worldToScreen(view, x, z);
    const s = HANDLE_PX * 0.7;
    ctx.fillStyle = '#f59e0b';
    ctx.strokeStyle = '#0f172a';
    ctx.fillRect(c.x - s, c.y - s, s * 2, s * 2);
    ctx.strokeRect(c.x - s, c.y - s, s * 2, s * 2);
    const y = heights?.[i] ?? 0;
    if (y > 0) {
      ctx.fillStyle = '#fde68a';
      ctx.fillText(`${y} m`, c.x + s + 3, c.y - s);
    }
  });
}

/** A road's band along its points, in screen pixels. */
export function strokePath(ctx: CanvasRenderingContext2D, view: PlanView, p: { points: ReadonlyArray<readonly number[]>; widthM?: number }, color: string, alpha = 0.35): void {
  if (p.points.length < 2) return;
  ctx.save();
  ctx.beginPath();
  p.points.forEach((q, i) => {
    const c = worldToScreen(view, q[0], q[1]);
    if (i === 0) ctx.moveTo(c.x, c.y);
    else ctx.lineTo(c.x, c.y);
  });
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(3, (p.widthM ?? 20) * view.pxPerM);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}
