import { HUD_COLORS } from '../hud/hudPainter';

/** A gate that repairs the car: a cross, so that it is told from the round marks without its color. `r` is from its middle to an end. */
export function drawPitMark(ctx: Pick<CanvasRenderingContext2D, 'save' | 'restore' | 'fillRect' | 'fillStyle'>, x: number, y: number, r: number): void {
  const bar = r * 0.7;
  ctx.save();
  for (const [color, edge] of [[HUD_COLORS.dark, 1.4], [HUD_COLORS.pit, 0]] as const) {
    ctx.fillStyle = color;
    ctx.fillRect(x - r - edge, y - bar / 2 - edge, (r + edge) * 2, bar + edge * 2);
    ctx.fillRect(x - bar / 2 - edge, y - r - edge, bar + edge * 2, (r + edge) * 2);
  }
  ctx.restore();
}
