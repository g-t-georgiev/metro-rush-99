import { ENGINE_REDLINE_NORM } from '@metro/sim/engine/physics';

/** Archivo Narrow for all of the HUD. */
export const HUD_FONT = '"Archivo Narrow", "Archivo", "Arial Narrow", Arial, sans-serif';

/**
 * The arcs of the gauge: the engine's revs from yellow through orange to red,
 * in five parts, and over them the N2O left, in blue. All in the gauge's own
 * units, `GAUGE` wide and high; the painter scales them to their place.
 */
export const GAUGE = { w: 174, h: 108 } as const;
/** The bottle's room, left of where the arcs begin. */
const BOTTLE_W = GAUGE.w - 158;

/** Colours along an arc, from its start to its end. */
export const REV_COLORS = ['#FFE95C', '#FFD02E', '#FF9A1F', '#FF5A22', '#FF2430'] as const;
const N2O_COLORS = ['#A5F6FF', '#35D6FF', '#1E9BFF', '#3B62FF'] as const;
const N2O_GLOW = '#1EA7FF';
const DARK = '#0B0E11';
const RED_ZONE = '#FF2430';
const BOTTLE = '#DDF6FF';

/** A stretch of an ellipse that gets wider along the way, inward from its outer edge. */
interface Arc {
  rx: number;
  ry: number;
  from: number;
  to: number;
}
const CENTER = { x: BOTTLE_W + 146, y: 98 };
const REVS: Arc = { rx: 142, ry: 78, from: 1.6, to: 8.5 };
const N2O: Arc = { rx: 150, ry: 86, from: 1, to: 3.4 };
/** Where the arcs begin and end, degrees: from the far left over the top to a little past it. */
const START = 194;
const SWEEP = 80;

/** The rev arc's parts, and half the gap between two of them, in shares of its length. */
const PARTS = 5;
const HALF_GAP = 0.005;
/** How many straight pieces a whole arc is made of. */
const PIECES = 40;

const channel = (hex: string, i: number) => Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);

/** The colour at a share of the way through a row of them. */
export function colorAlong(colors: readonly string[], share: number): string {
  const u = Math.max(0, Math.min(0.9999, share)) * (colors.length - 1);
  const i = Math.floor(u);
  return `rgb(${[0, 1, 2].map((c) => Math.round(channel(colors[i], c) * (1 - u + i) + channel(colors[i + 1], c) * (u - i))).join(',')})`;
}

type Run = readonly [from: number, to: number];
const parts: ReadonlyArray<Run> = Array.from({ length: PARTS }, (_, i) => [i / PARTS + (i > 0 ? HALF_GAP : 0), (i + 1) / PARTS - (i < PARTS - 1 ? HALF_GAP : 0)]);

type Ctx = CanvasRenderingContext2D;

function trace(ctx: Ctx, arc: Arc, [from, to]: Run, more: number): void {
  const steps = Math.max(1, Math.ceil((to - from) * PIECES));
  const point = (i: number, outer: boolean) => {
    const u = from + ((to - from) * i) / steps;
    const a = ((START + SWEEP * u) * Math.PI) / 180;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    const [nx, ny] = [c / arc.rx, s / arc.ry];
    const out = (outer ? more : -(arc.from + (arc.to - arc.from) * u + more)) / Math.hypot(nx, ny);
    return [CENTER.x + arc.rx * c + nx * out, CENTER.y + arc.ry * s + ny * out] as const;
  };
  ctx.moveTo(...point(0, true));
  for (let i = 1; i <= steps; i++) ctx.lineTo(...point(i, true));
  for (let i = steps; i >= 0; i--) ctx.lineTo(...point(i, false));
  ctx.closePath();
}

function fill(ctx: Ctx, arc: Arc, runs: readonly Run[], color: string | CanvasGradient, alpha = 1, more = 0): void {
  ctx.beginPath();
  for (const run of runs) trace(ctx, arc, run, more);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.fill();
  ctx.globalAlpha = 1;
}

/** Where along the arc a share of it lies, from left to right: an arc only ever goes right, so colours along it are colours across. */
const across = (arc: Arc, u: number) => CENTER.x + arc.rx * Math.cos(((START + SWEEP * u) * Math.PI) / 180);

function gradient(ctx: Ctx, arc: Arc, colors: readonly string[]): CanvasGradient {
  const [x0, x1] = [across(arc, 0), across(arc, 1)];
  const g = ctx.createLinearGradient(x0, 0, x1, 0);
  for (let i = 0; i <= 16; i++) g.addColorStop(Math.max(0, Math.min(1, (across(arc, i / 16) - x0) / (x1 - x0))), colorAlong(colors, i / 16));
  return g;
}

/** Both arcs, with everything that never changes under them. `n2o` and `rpm` are shares, 0..1. */
export function paintArcs(ctx: Ctx, rpm: number, n2o: number, burning: boolean): void {
  const all: Run = [0, 1];
  fill(ctx, REVS, [all], DARK, 0.5, 1.2);
  fill(ctx, N2O, [all], DARK, 0.5, 1.1);
  fill(ctx, REVS, parts, '#FFFFFF', 0.28);
  fill(ctx, REVS, [[ENGINE_REDLINE_NORM, 1]], RED_ZONE, 0.42);
  const revs = parts.flatMap(([from, to]): Run[] => (from < rpm ? [[from, Math.min(to, rpm)]] : []));
  if (revs.length > 0) fill(ctx, REVS, revs, gradient(ctx, REVS, REV_COLORS));
  fill(ctx, N2O, [all], '#FFFFFF', 0.24);
  if (n2o > 0) {
    const left: Run = [0, Math.min(1, n2o)];
    // The glow, without the cost of a blurred shadow in every picture.
    for (const [more, alpha] of burning ? ([[4.2, 0.14], [2.6, 0.2], [1.2, 0.4]] as const) : ([[2.2, 0.14], [1, 0.3]] as const)) fill(ctx, N2O, [left], N2O_GLOW, alpha, more);
    fill(ctx, N2O, [left], gradient(ctx, N2O, N2O_COLORS), 1, burning ? 0.4 : 0);
  }
  bottle(ctx);
  word(ctx);
}

/** A nitro bottle left of where the N2O arc begins, standing level with that point, with a dark rim so that it shows on a pale road too. */
function bottle(ctx: Ctx): void {
  ctx.save();
  ctx.translate(6, 68);
  ctx.scale(22 / 24, 22 / 24);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [color, width, alpha] of [[DARK, 5, 0.6], [BOTTLE, 2, 0.85]] as const) {
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(-3, 9);
    ctx.lineTo(-3, -2.5);
    ctx.quadraticCurveTo(-3, -5.5, 0, -5.5);
    ctx.quadraticCurveTo(3, -5.5, 3, -2.5);
    ctx.lineTo(3, 9);
    ctx.closePath();
    ctx.moveTo(0, -5.5);
    ctx.lineTo(0, -8.5);
    ctx.moveTo(-2.5, -8.5);
    ctx.lineTo(2.5, -8.5);
    ctx.stroke();
    ctx.fill();
  }
  ctx.restore();
}

/** What the blue arc is, over its far end. */
function word(ctx: Ctx): void {
  ctx.save();
  ctx.font = `italic 700 10.5px ${HUD_FONT}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = 0.7;
  ctx.lineWidth = 2.2;
  ctx.strokeStyle = DARK;
  ctx.strokeText('N2O', GAUGE.w - 1, 4);
  ctx.globalAlpha = 0.95;
  ctx.fillStyle = BOTTLE;
  ctx.fillText('N2O', GAUGE.w - 1, 4);
  ctx.restore();
}
