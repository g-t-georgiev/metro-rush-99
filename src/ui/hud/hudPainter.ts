import type { Rect } from '../../game/mirrorLayout';
import { colorAlong, GAUGE, paintArcs, REV_COLORS } from './gaugePainter';
import type { HudLayout } from './hudLayout';
import type { HudReadouts, Readout } from './hudReadouts';

/** The HUD's few colours. The dark one outlines everything, so it reads on snow and sky as well as at night. */
export const HUD_COLORS = {
  text: '#FFFFFF',
  dark: '#0B0E11',
  accent: '#FFC02E',
  /** A chase's flash and a raised bridge on the maps. */
  redline: '#A8402F',
  /** Past the redline. */
  over: '#FF5A3C',
  player: '#D9480F',
  others: '#5AA9E6',
  /** The cars the player races. */
  racing: '#FF5CC8',
  /** Gates that repair the car. */
  pit: '#22D3EE',
} as const;

export const HUD_FONT = '"Archivo Narrow", "Archivo", "Arial Narrow", Arial, sans-serif';

type Ctx = CanvasRenderingContext2D;
/** How far outlines and shadows reach past what they belong to. */
const SHADOW_PX = 14;
/** The parts of the picture that are drawn apart, each only when what it shows changes. */
type Region = 'stats' | 'target' | 'warning' | 'time' | 'gaps' | 'bars' | 'drive';
type Weight = 500 | 600 | 700;
type Align = 'left' | 'right' | 'center';

/** From the middle of a line of text down to its baseline, times the text's size. */
const BASE = 0.34;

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
      { name: 'target', key: JSON.stringify([r.target?.text, arrow]), box: l.target, draw: () => this.target(r) },
      { name: 'warning', key: JSON.stringify(r.warning), box: l.warning, draw: () => r.warning && this.warning(r.warning) },
      { name: 'stats', key: JSON.stringify(r.stats), box: l.stats, draw: () => this.stats(r.stats) },
      { name: 'time', key: JSON.stringify(r.time), box: l.time, draw: () => r.time && this.time(r.time) },
      { name: 'gaps', key: JSON.stringify(r.gaps), box: l.gaps, draw: () => this.gaps(r.gaps) },
      { name: 'bars', key: JSON.stringify([share(r.damage), r.trouble]), box: l.bars, draw: () => this.bars(r) },
      { name: 'drive', key: JSON.stringify([revs, share(r.nitro), r.burning, r.gear, r.box, r.shift, r.speed]), box: l.drive, draw: () => this.drive(r, revs) },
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

  private setFont(px: number, weight: Weight, slanted = false): void {
    this.ctx.font = `${slanted ? 'italic ' : ''}${weight} ${px}px ${HUD_FONT}`;
  }

  /** White (or accent) text with a crisp dark outline and a soft shadow. */
  private text(value: string, x: number, y: number, px: number, weight: Weight, align: Align = 'left', color: string = HUD_COLORS.text, slanted = false): void {
    const { ctx, dpr } = this;
    this.setFont(px, weight, slanted);
    ctx.textAlign = align;
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = HUD_COLORS.dark;
    ctx.lineWidth = outlinePx(px);
    ctx.shadowColor = 'rgba(11,14,17,.8)';
    ctx.shadowBlur = 6 * dpr;
    ctx.shadowOffsetY = dpr;
    ctx.strokeText(value, x, y);
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = color;
    ctx.fillText(value, x, y);
  }

  /** A row of labels over their values, on the side the layout gives. */
  private stats(stats: readonly Readout[]): void {
    const { stats: box, font, touch, scale, infoAlign } = this.layout;
    const gap = (touch ? 14 : 22) * scale;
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
    const toRight = infoAlign === 'right';
    let x = toRight ? box.x + box.w - total() : box.x;
    stats.forEach((s, i) => {
      const at = toRight ? x + w[i] : x;
      this.text(s.label, at, box.y + font.label * 0.9, font.label, 500, infoAlign);
      this.text(s.value, at, box.y + box.h - font.value * 0.2, value, 700, infoAlign, s.warn ? HUD_COLORS.accent : HUD_COLORS.text);
      x += w[i] + space;
    });
  }

  /** The next stop: which way, its name and, in amber, how far. */
  private target({ target }: Readonly<HudReadouts>): void {
    if (!target) return;
    const { target: box, font, infoAlign } = this.layout;
    const px = font.line;
    const room = px * 1.25;
    const base = box.y + box.h / 2 + px * BASE;
    const [name, far] = splitDistance(this.fit(target.text, box.w - room, px));
    this.setFont(px, 600);
    const nameW = name ? this.ctx.measureText(`${name} `).width : 0;
    const total = nameW + this.ctx.measureText(far).width;
    const x = infoAlign === 'right' ? box.x + box.w - total : box.x + room;
    this.arrow(x - room + px * 0.45, box.y + box.h / 2, px * 0.42, target.bearingRad);
    if (name) this.text(name, x, base, px, 600);
    this.text(far, x + nameW, base, px, 600, 'left', name ? HUD_COLORS.accent : HUD_COLORS.text);
  }

  /** Dark words on an amber pill, in the middle over the messages. */
  private warning(words: string): void {
    const { ctx } = this;
    const { warning: box, font } = this.layout;
    const px = font.msg;
    this.setFont(px, 700);
    const w = Math.min(box.w, ctx.measureText(words).width + px * 1.6);
    const mid = box.x + box.w / 2;
    this.pill(mid - w / 2 - 1, box.y - 1, w + 2, box.h + 2, HUD_COLORS.dark);
    this.pill(mid - w / 2, box.y, w, box.h, HUD_COLORS.accent);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = HUD_COLORS.dark;
    ctx.fillText(words, mid, box.y + box.h / 2 + px * BASE);
  }

  /** A bar with round ends. */
  private pill(x: number, y: number, w: number, h: number, color: string): void {
    const { ctx } = this;
    if (w <= 0) return;
    const r = Math.min(h, w) / 2;
    ctx.beginPath();
    ctx.arc(x + r, y + h / 2, r, Math.PI / 2, Math.PI * 1.5);
    ctx.arc(x + w - r, y + h / 2, r, -Math.PI / 2, Math.PI / 2);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  }

  /** Cuts a street's name, never the distance at the end. */
  private fit(text: string, width: number, px: number): string {
    this.setFont(px, 600);
    if (this.ctx.measureText(text).width <= width) return text;
    const [name, far] = splitDistance(text);
    let cut = name;
    while (cut.length > 1 && this.ctx.measureText(`${cut}… ${far}`).width > width) cut = cut.slice(0, -1).trimEnd();
    return cut.length > 2 ? `${cut}… ${far}` : far;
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
    ctx.lineWidth = Math.max(2, size * 0.4);
    ctx.stroke();
    ctx.fillStyle = HUD_COLORS.accent;
    ctx.fill();
    ctx.restore();
  }

  private time(t: Readout): void {
    const { time: box, font } = this.layout;
    const x = box.x + box.w / 2;
    // Both lines together in the middle, where the place is higher than they are.
    const spare = (box.h - font.label * 1.15 - font.clock * 1.12) / 2;
    this.text(t.label, x, box.y + spare + font.label * 0.9, font.label, 500, 'center');
    this.text(t.value, x, box.y + box.h - spare - font.clock * 0.2, font.clock, 700, 'center', t.warn ? HUD_COLORS.accent : HUD_COLORS.text);
  }

  private gaps(rows: readonly Readout[]): void {
    const { gaps: box, font, infoAlign } = this.layout;
    const px = font.line;
    const base = box.y + box.h / 2 + px * BASE;
    this.setFont(px, 700);
    const widths = rows.map(({ label, value }) => [this.ctx.measureText(`${label} `).width, this.ctx.measureText(value).width]);
    const total = widths.reduce((sum, [a, b]) => sum + a + b, 0) + px * 0.5 * Math.max(0, rows.length - 1);
    let x = infoAlign === 'right' ? box.x + box.w - total : box.x;
    rows.forEach(({ label, value, warn }, i) => {
      this.text(label, x, base, px, 500);
      this.text(value, x + widths[i][0], base, px, 700, 'left', warn ? HUD_COLORS.accent : HUD_COLORS.text);
      x += widths[i][0] + widths[i][1] + px * 0.5;
    });
  }

  /** Over (on phones under) the gauge, from the right: the damage bar, its name, then what is wrong with the engine. */
  private bars(r: Readonly<HudReadouts>): void {
    const { bars: box } = this.layout;
    const px = Math.max(10, box.h * 0.78);
    const base = box.y + box.h / 2 + px * BASE;
    let x = box.x + box.w;
    if (r.damage !== null) {
      const w = box.h * 3.2;
      const h = Math.max(4, box.h * 0.34);
      const y = box.y + (box.h - h) / 2;
      this.pill(x - w - 1, y - 1, w + 2, h + 2, HUD_COLORS.dark);
      this.pill(x - w, y, w, h, 'rgba(255,255,255,.35)');
      this.pill(x - w, y, Math.max(h, w * Math.max(0, Math.min(1, r.damage))), h, colorAlong(REV_COLORS, r.damage));
      x -= w + box.h * 0.5;
      this.text('Damage', x, base, px, 600, 'right');
      x -= this.ctx.measureText('Damage').width + box.h * 0.5;
    }
    if (r.trouble) this.text(r.trouble, x, base, px, 700, 'right', HUD_COLORS.accent);
  }

  /** The two arcs, and inside them the gear with the gearbox beside it, the speed and its unit. */
  private drive(r: Readonly<HudReadouts>, rpm: number): void {
    const { drive: box } = this.layout;
    const { ctx } = this;
    const k = box.w / GAUGE.w;
    ctx.save();
    ctx.translate(box.x, box.y);
    ctx.scale(k, k);
    paintArcs(ctx, rpm, r.nitro, r.burning);
    ctx.restore();

    const right = box.x + box.w;
    const gearMid = box.y + 49 * k;
    // The gearbox: small letters in a frame.
    const small = Math.max(8.5, 10 * k);
    this.setFont(small, 700);
    const frameW = ctx.measureText(r.box).width + 5.6 * k;
    const frameH = small + 5.2 * k;
    ctx.beginPath();
    ctx.rect(right - frameW, gearMid - frameH / 2, frameW, frameH);
    ctx.fillStyle = 'rgba(11,14,17,.5)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.8)';
    ctx.lineWidth = 1;
    ctx.stroke();
    // Its frame sets it off already.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = HUD_COLORS.text;
    ctx.fillText(r.box, right - frameW / 2, gearMid + small * BASE);

    const color = r.shift === 'now' ? HUD_COLORS.over : HUD_COLORS.accent;
    const gearX = right - frameW - 7 * k;
    this.text(r.gear, gearX, gearMid + 25 * k * BASE, 25 * k, 700, 'right', color, true);
    if (r.shift) this.arrow(gearX - ctx.measureText(r.gear).width - 9 * k, gearMid, 5 * k, 0);

    const base = box.y + 99.5 * k;
    this.text(String(r.speed), right - 32 * k, base, 47 * k, 700, 'right', HUD_COLORS.text, true);
    this.text('km/h', right, base, Math.max(10, 12 * k), 600, 'right', HUD_COLORS.text, true);
  }
}

/** A stop's name and the distance after it. */
function splitDistance(text: string): [name: string, far: string] {
  const [, name, far] = /^(?:(.*) )?(\d+ m)$/.exec(text) ?? [text, text, ''];
  return [name ?? '', far];
}

/** The outline's width: strong enough to see on small text, not so heavy it closes big digits. */
export function outlinePx(px: number): number {
  return Math.max(2, Math.min(6, px * 0.08));
}

const grow = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, w: r.w + by * 2, h: r.h + by * 2 });

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}
