import { HUD_COLORS } from '../hud/hudPainter';

/** A car the player races: a diamond with a white edge, so that it is told from the round marks without its color. `r` is from its middle to a corner. */
export function drawRacerMark(ctx: Pick<CanvasRenderingContext2D, 'save' | 'restore' | 'beginPath' | 'moveTo' | 'lineTo' | 'closePath' | 'fill' | 'stroke' | 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'lineJoin'>, x: number, y: number, r: number): void {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = HUD_COLORS.dark;
  ctx.lineWidth = r * 0.75;
  ctx.stroke();
  ctx.strokeStyle = HUD_COLORS.text;
  ctx.lineWidth = r * 0.35;
  ctx.stroke();
  ctx.fillStyle = HUD_COLORS.racing;
  ctx.fill();
  ctx.restore();
}
