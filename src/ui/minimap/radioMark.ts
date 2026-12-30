import { HUD_COLORS } from '../hud/hudPainter';

/** A place the police radio has just named, and when that was (the page's clock, ms). */
export interface RadioMark {
  readonly x: number;
  readonly z: number;
  readonly block: boolean;
  readonly sinceMs: number;
}

/** The last share of its time over which a mark fades. */
const FADES = 0.4;

/** How strongly a mark still shows, 1 to 0. */
export function radioMarkStrength(sinceMs: number, nowMs: number, sec: number): number {
  const left = 1 - (nowMs - sinceMs) / (sec * 1000);
  return Math.min(1, Math.max(0, left / FADES));
}

/**
 * Four corners round the place, open in the middle so that a car's own mark shows through: no other mark looks so, whatever its color.
 * A roadblock has a bar across as well. `r` is from the middle to a side.
 */
export function drawRadioMark(ctx: Pick<CanvasRenderingContext2D, 'save' | 'restore' | 'beginPath' | 'moveTo' | 'lineTo' | 'stroke' | 'strokeStyle' | 'lineWidth' | 'lineJoin' | 'globalAlpha'>, x: number, y: number, r: number, block: boolean, strength: number): void {
  const arm = r * 0.6;
  ctx.save();
  ctx.globalAlpha = strength;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      ctx.moveTo(x + sx * (r - arm), y + sy * r);
      ctx.lineTo(x + sx * r, y + sy * r);
      ctx.lineTo(x + sx * r, y + sy * (r - arm));
    }
  }
  if (block) {
    ctx.moveTo(x - r * 0.55, y);
    ctx.lineTo(x + r * 0.55, y);
  }
  for (const [color, width] of [[HUD_COLORS.dark, 4.6], [block ? HUD_COLORS.accent : HUD_COLORS.text, 2]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  ctx.restore();
}
