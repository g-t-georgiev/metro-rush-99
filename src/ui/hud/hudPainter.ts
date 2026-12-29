import { ENGINE_REDLINE_NORM } from '@metro/sim/engine/physics';
import type { Rect } from '../../game/mirrorLayout';
import type { HudLayout } from './hudLayout';
import type { HudReadouts, Readout } from './hudReadouts';

/** The HUD's few colours. The dark one outlines everything, so it reads on snow and sky as well as at night. */
export const HUD_COLORS = {
  text: '#FFFFFF',
  dark: '#0B0E11',
  accent: '#FFC02E',
  redline: '#A8402F',
  player: '#D9480F',
  others: '#5AA9E6',
  /** The cars the player races. */
  racing: '#FF5CC8',
  /** Gates that repair the car. */
  pit: '#22D3EE',
  track: '#9AA3AB',
} as const;

export const HUD_FONT = '"Archivo Narrow", "Archivo", "Arial Narrow", Arial, sans-serif';

type Ctx = CanvasRenderingContext2D;
/** How far outlines and shadows reach past what they belong to. */
const SHADOW_PX = 14;
/** The parts of the picture that are drawn apart, each only when what it shows changes. */
type Region = 'stats' | 'target' | 'time' | 'gaps' | 'bars' | 'drive';

/** The rev curve in a unit box: flat at idle, climbing towards the redline. Even steps along its length. */
const REV_CURVE: ReadonlyArray<readonly [number, number]> = (() => {
  const raw: Array<[number, number]> = [];
  for (let i = 0; i <= 200; i++) {
    const t = i / 200;
    const u = 1 - t;
    // Cubic Bezier from bottom left to top right.
    raw.push([3 * u * u * t * 0.45 + 3 * u * t * t * 0.76 + t ** 3, u ** 3 + 3 * u * u * t * 0.96 + 3 * u * t * t * 0.6]);
  }
  const at = [0];
  for (let i = 1; i < raw.length; i++) at.push(at[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], (raw[i][1] - raw[i - 1][1]) * 0.24));
  const total = at[at.length - 1];
  let k = 0;
  return Array.from({ length: 101 }, (_, i) => {
    while (k < at.length - 1 && at[k] < (i / 100) * total) k++;
    return raw[k];
  });
})();

/** Draws the read-outs on a transparent canvas over the game, a region at a time. */
export class HudPainter {
  private readonly keys = new Map<Region, string>();
  /** Regions drawn since the start, for measuring. */
  public paints = 0;

  constructor(
    private readonly ctx: Ctx,
    private layout: HudLayout,
    private dpr: number,
  ) {}

  /** After a resize or once the font is in: everything is drawn afresh. */
  public reset(layout: HudLayout, dpr: number): void {
    this.layout = layout;
    this.dpr = dpr;
    this.keys.clear();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.ctx.canvas.width, this.ctx.canvas.height);
  }

  /** `rpm` is the smoothed one, 0..1. Returns whether anything was drawn. */
  public paint(r: Readonly<HudReadouts>, rpm: number): boolean {
    const l = this.layout;
    const arrow = r.target ? Math.round(r.target.bearingRad * 24) : 0;
    const share = (v: number | null) => (v === null ? null : Math.round(v * 50));
    const revs = Math.round(Math.max(0, Math.min(1, rpm)) * 150) / 150;
    const regions: Array<{ name: Region; key: string; box: Rect; draw: () => void }> = [
      {
        name: 'target',
        key: JSON.stringify([r.target?.text, arrow, r.warning]),
        box: l.warning ? union(l.target, l.warning) : l.target,
        draw: () => this.lines(r),
      },
      { name: 'stats', key: JSON.stringify(r.stats), box: l.stats, draw: () => this.stats(r.stats) },
      { name: 'time', key: JSON.stringify(r.time), box: l.time, draw: () => r.time && this.time(r.time) },
      { name: 'gaps', key: JSON.stringify(r.gaps), box: l.gaps, draw: () => this.gaps(r.gaps) },
      { name: 'bars', key: JSON.stringify([share(r.damage), share(r.nitro), r.trouble]), box: l.bars, draw: () => this.bars(r) },
      { name: 'drive', key: JSON.stringify([revs, r.gear, r.shift, r.speed]), box: l.drive, draw: () => this.drive(r, revs) },
    ].map((g) => ({ ...g, name: g.name as Region, box: grow(g.box, SHADOW_PX) }));

    const dirty = new Set(regions.filter((g) => this.keys.get(g.name) !== g.key));
    if (dirty.size === 0) return false;
    // Wiping one region cuts the shadows of one that touches it, so those are drawn again too.
    for (const g of dirty) for (const other of regions) if (overlaps(g.box, other.box)) dirty.add(other);

    const { ctx, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const { box } of dirty) ctx.clearRect(box.x, box.y, box.w, box.h);
    for (const { name, key, box, draw } of dirty) {
      this.keys.set(name, key);
      this.paints++;
      ctx.save();
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.w, box.h);
      ctx.clip();
      draw();
      ctx.restore();
    }
    return true;
  }

  private setFont(px: number, weight: 500 | 600 | 700): void {
    this.ctx.font = `${weight} ${px}px ${HUD_FONT}`;
  }

  /** White (or accent) text with a crisp dark outline and a soft shadow. */
  private text(value: string, x: number, y: number, px: number, weight: 500 | 600 | 700, align: 'left' | 'right' | 'center' = 'left', color: string = HUD_COLORS.text): void {
    const { ctx, dpr } = this;
    this.setFont(px, weight);
    ctx.textAlign = align;
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = HUD_COLORS.dark;
    ctx.lineWidth = outlinePx(px);
    ctx.shadowColor = 'rgba(11,14,17,.85)';
    ctx.shadowBlur = 8 * dpr;
    ctx.shadowOffsetY = 2 * dpr;
    ctx.strokeText(value, x, y);
    ctx.shadowColor = 'transparent';
    ctx.strokeText(value, x, y);
    ctx.fillStyle = color;
    ctx.fillText(value, x, y);
  }

  private stats(stats: readonly Readout[]): void {
    const { stats: box, font, touch, scale } = this.layout;
    const gap = (touch ? 22 : 40) * scale;
    const widths = (value: number) =>
      stats.map((s) => {
        this.setFont(font.label, 500);
        const label = this.ctx.measureText(s.label).width;
        this.setFont(value, 700);
        return Math.max(label, this.ctx.measureText(s.value).width);
      });
    // Long read-outs (a tail's distance and its range) shrink together until all fit.
    let value = font.value;
    let space = gap;
    let w = widths(value);
    const total = () => w.reduce((sum, x) => sum + x, 0) + space * (stats.length - 1);
    while (stats.length > 0 && total() > box.w && value > font.label) {
      value *= 0.92;
      space = Math.max(gap * 0.4, space * 0.92);
      w = widths(value);
    }
    let x = box.x;
    stats.forEach((s, i) => {
      const color = s.warn ? HUD_COLORS.accent : HUD_COLORS.text;
      this.text(s.label, x, box.y + font.label * 0.85, font.label, 500);
      this.text(s.value, x, box.y + box.h - font.value * 0.1, value, 700, 'left', color);
      x += w[i] + space;
    });
  }

  private lines(r: Readonly<HudReadouts>): void {
    const { target: box, warning, font } = this.layout;
    const px = font.small;
    const line = warning ? box.h : box.h / 2;
    if (r.target) {
      const size = px * 0.42;
      this.arrow(box.x + size, box.y + line * 0.5, size, r.target.bearingRad);
      this.text(this.fit(r.target.text, box.w - px * 1.3, px), box.x + px * 1.3, box.y + line * 0.5 + px * 0.34, px, 500);
    }
    if (!r.warning) return;
    if (warning) {
      const at = r.target ? warning : box;
      this.text(r.warning, warning.x + warning.w / 2, at.y + at.h * 0.5 + px * 0.34, px, 700, 'center', HUD_COLORS.accent);
    } else this.text(r.warning, box.x, box.y + (r.target ? line * 1.5 : line * 0.5) + px * 0.34, px, 700, 'left', HUD_COLORS.accent);
  }

  /** Cuts a street's name, never the distance at the end. */
  private fit(text: string, width: number, px: number): string {
    this.setFont(px, 500);
    if (this.ctx.measureText(text).width <= width) return text;
    const [, name, dist] = /^(.*?)( \d+ m)$/.exec(text) ?? [text, text, ''];
    let cut = name;
    while (cut.length > 1 && this.ctx.measureText(`${cut}…${dist}`).width > width) cut = cut.slice(0, -1).trimEnd();
    return cut.length > 2 ? `${cut}…${dist}` : dist.trim();
  }

  private arrow(x: number, y: number, size: number, turn: number): void {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.beginPath();
    ctx.moveTo(0, -size);
    ctx.lineTo(size * 0.8, size * 0.9);
    ctx.lineTo(0, size * 0.45);
    ctx.lineTo(-size * 0.8, size * 0.9);
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = HUD_COLORS.dark;
    ctx.lineWidth = 3.5 * Math.max(1, this.layout.scale);
    ctx.stroke();
    ctx.fillStyle = HUD_COLORS.accent;
    ctx.fill();
    ctx.restore();
  }

  private time(t: Readout): void {
    const { time: box, font, touch } = this.layout;
    const align = touch && this.layout.buttons ? 'left' : 'right';
    const x = align === 'left' ? box.x : box.x + box.w;
    this.text(t.label, x, box.y + font.label * 0.85, font.label, 500, align);
    this.text(t.value, x, box.y + box.h - font.value * 0.1, font.value, 700, align, t.warn ? HUD_COLORS.accent : HUD_COLORS.text);
  }

  private gaps(rows: readonly Readout[]): void {
    const { gaps: box, font } = this.layout;
    const px = font.small;
    const stacked = box.w < px * 12;
    const line = stacked ? box.h / 3 : box.h;
    let { x, y } = box;
    for (const { label, value, warn } of rows) {
      const base = y + line / 2 + px * 0.34;
      this.text(label, x, base, px, 500);
      const at = x + (stacked ? px * 3.1 : this.ctx.measureText(`${label} `).width);
      this.text(value, at, base, px, 700, 'left', warn ? HUD_COLORS.accent : HUD_COLORS.text);
      if (stacked) y += line;
      else x = at + this.ctx.measureText(value).width + px * 0.5;
    }
  }

  /** From the bottom up: damage, N2O, then what is wrong with the engine. */
  private bars(r: Readonly<HudReadouts>): void {
    const { bars: box, font, touch, scale } = this.layout;
    const rows: Array<[string, number]> = [];
    if (r.damage !== null) rows.push(['Damage', r.damage]);
    if (r.nitro !== null) rows.push(['N2O', r.nitro]);
    if (touch) {
      const line = box.h / 3;
      let y = box.y;
      for (const [label, share] of rows) {
        this.text(label, box.x, y + font.small * 0.85, font.small, 500);
        this.bar({ x: box.x + box.w * 0.42, y: y + font.small * 0.25, w: box.w * 0.58, h: 6 * scale }, share);
        y += line;
      }
      if (r.trouble) this.text(r.trouble, box.x, y + font.small * 0.85, font.small, 700, 'left', HUD_COLORS.accent);
      return;
    }
    let y = box.y + box.h;
    for (const [label, share] of rows) {
      this.bar({ x: box.x, y: y - 8 * scale, w: box.w, h: 8 * scale }, share);
      this.text(label, box.x, y - 15 * scale, font.small, 500);
      y -= 42 * scale;
    }
    if (r.trouble) this.text(r.trouble, box.x, y - 2 * scale, font.small, 700, 'left', HUD_COLORS.accent);
  }

  private bar(b: Rect, share: number): void {
    const { ctx } = this;
    const edge = 2 * Math.max(1, this.layout.scale);
    ctx.fillStyle = HUD_COLORS.dark;
    ctx.fillRect(b.x - edge, b.y - edge, b.w + edge * 2, b.h + edge * 2);
    ctx.fillStyle = HUD_COLORS.track;
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.fillStyle = HUD_COLORS.accent;
    ctx.fillRect(b.x, b.y, b.w * Math.max(0, Math.min(1, share)), b.h);
  }

  private drive(r: Readonly<HudReadouts>, rpm: number): void {
    const { drive: box, font, touch, scale } = this.layout;
    const { ctx } = this;
    const curveH = (touch ? 30 : 70) * scale;
    const edge = (touch ? 8 : 12) * scale;
    const x = (i: number) => box.x + edge / 2 + REV_CURVE[i][0] * (box.w - edge);
    const y = (i: number) => box.y + edge / 2 + REV_CURVE[i][1] * (curveH - edge);
    const stroke = (from: number, to: number, width: number, color: string) => {
      if (to <= from) return;
      ctx.beginPath();
      ctx.moveTo(x(from), y(from));
      for (let i = from + 1; i <= to; i++) ctx.lineTo(x(i), y(i));
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.stroke();
    };
    ctx.lineJoin = 'round';
    ctx.lineCap = 'butt';
    const line = (touch ? 5 : 8) * scale;
    const red = Math.round(ENGINE_REDLINE_NORM * 100);
    stroke(0, 100, edge, HUD_COLORS.dark);
    stroke(0, red, line, HUD_COLORS.track);
    stroke(red, 100, line, HUD_COLORS.redline);
    stroke(0, Math.round(rpm * 100), line, r.shift === 'now' ? HUD_COLORS.accent : HUD_COLORS.text);

    const base = box.y + box.h - 5 * scale;
    this.setFont(font.unit, 500);
    const unit = ctx.measureText('km/h').width;
    this.text(r.gear, box.x + 4 * scale, base, font.gear, 700, 'left', r.shift ? HUD_COLORS.accent : HUD_COLORS.text);
    if (r.shift) this.arrow(box.x + 4 * scale + font.gear * 0.45, base - font.gear * 1.15, font.gear * 0.26, 0);
    this.text(String(r.speed), box.x + box.w - unit - 8 * scale, base, font.speed, 700, 'right');
    this.text('km/h', box.x + box.w - 2 * scale, base, font.unit, 500, 'right');
  }
}

/** The outline's width: strong enough to see on small text, not so heavy it closes big digits. */
export function outlinePx(px: number): number {
  return Math.max(3, Math.min(8, px * 0.13));
}

const grow = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, w: r.w + by * 2, h: r.h + by * 2 });

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}
