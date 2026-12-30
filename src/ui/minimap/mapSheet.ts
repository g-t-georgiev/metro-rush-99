import type { CityMapLayout } from '@metro/sim/game/cityBake';
import { HUD_COLORS } from '../hud/hudPainter';
import { RADAR_RANGE_M, type RadarView } from './radarMath';

const MAP = { park: 'rgba(120, 150, 120, 0.22)', water: 'rgba(120, 150, 180, 0.3)', road: '#C9CED2', bridge: '#E4E7E9' } as const;
/** How far one may drive from the middle of a sheet at speed before the next is drawn, m. */
const SLACK_M = 120;
const HALF_M = RADAR_RANGE_M.far + SLACK_M;
/** A new sheet lies this far ahead of the car, m. */
const AHEAD_M = 80;
/** The grid's streets, m wide. */
const STREET_M = 20;

type Road = readonly [ax: number, az: number, bx: number, bz: number, width: number];
type Pen = CanvasRenderingContext2D;

/**
 * The streets round the car, drawn once with north up and then only turned
 * and moved under the small map, until the car gets near the edge of it.
 */
export class MapSheet {
  /** How often one was drawn, for tests. */
  public drawn = 0;
  private readonly canvas: HTMLCanvasElement;
  private readonly pen: Pen | null;
  private x = Infinity;
  private z = Infinity;
  private bridgeUp = false;

  /** `pxPerMeter`: as sharp as the map is at its nearest. */
  constructor(
    private readonly layout: CityMapLayout,
    private readonly pxPerMeter: number,
    makeCanvas: () => HTMLCanvasElement = () => document.createElement('canvas'),
  ) {
    this.canvas = makeCanvas();
    this.canvas.width = this.canvas.height = Math.ceil(HALF_M * 2 * pxPerMeter);
    this.pen = this.canvas.getContext('2d');
  }

  /** Whether everything within `rangeM` of a place is on the sheet. */
  public covers(x: number, z: number, rangeM: number): boolean {
    return Math.max(Math.abs(x - this.x), Math.abs(z - this.z)) + rangeM <= HALF_M;
  }

  public draw(ctx: Pen, view: RadarView, bridgeUp: boolean): void {
    const { centerX, centerZ, headingRad, pxPerMeter } = view;
    if (bridgeUp !== this.bridgeUp || !this.covers(centerX, centerZ, view.radiusPx / pxPerMeter)) {
      this.bridgeUp = bridgeUp;
      this.redraw(centerX + Math.sin(headingRad) * AHEAD_M, centerZ - Math.cos(headingRad) * AHEAD_M);
    }
    ctx.save();
    ctx.translate(view.cx, view.cy);
    ctx.rotate(-headingRad);
    ctx.scale(pxPerMeter, pxPerMeter);
    ctx.translate(-centerX, -centerZ);
    ctx.drawImage(this.canvas, this.x - HALF_M, this.z - HALF_M, HALF_M * 2, HALF_M * 2);
    const el = this.layout.elLoopRect;
    if (el) {
      // As thin at any zoom.
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
      ctx.lineWidth = 1.2 / pxPerMeter;
      ctx.strokeRect(el.minX, el.minZ, el.maxX - el.minX, el.maxZ - el.minZ);
    }
    ctx.restore();
  }

  private redraw(x: number, z: number): void {
    const { pen, canvas } = this;
    this.x = x;
    this.z = z;
    this.drawn++;
    if (!pen) return;
    const scale = canvas.width / (HALF_M * 2);
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, canvas.width, canvas.height);
    pen.setTransform(scale, 0, 0, scale, (HALF_M - x) * scale, (HALF_M - z) * scale);
    this.drawGround(pen);
    this.drawRoads(pen);
    this.drawBridges(pen);
  }

  private drawGround(pen: Pen): void {
    const { blocks, areas } = this.layout;
    for (const block of blocks) {
      if (block.kind !== 'park' && block.kind !== 'water') continue;
      pen.fillStyle = MAP[block.kind];
      this.rect(pen, block);
    }
    for (const kind of ['park', 'water'] as const) {
      for (const a of areas ?? []) {
        if (a.kind !== kind) continue;
        pen.fillStyle = MAP[kind];
        pen.beginPath();
        a.points.forEach(([x, z], i) => (i === 0 ? pen.moveTo(x, z) : pen.lineTo(x, z)));
        pen.closePath();
        pen.fill();
      }
    }
  }

  private drawRoads(pen: Pen): void {
    const { avenuesX, streetsZ, halfExtent: h, pathRoads } = this.layout;
    const near = this.nearby(pathRoads);
    for (const [color, extra] of [[HUD_COLORS.dark, 5], [MAP.road, 0]] as const) {
      const w = STREET_M + extra;
      pen.fillStyle = color;
      for (const x of avenuesX) pen.fillRect(x - w * 0.5, -h, w, h * 2);
      for (const z of streetsZ) pen.fillRect(-h, z - w * 0.5, h * 2, w);
      this.lines(pen, near, color, extra, 'round');
    }
  }

  private drawBridges(pen: Pen): void {
    const { blocks, bridgeRoads, deckRoads } = this.layout;
    this.lines(pen, this.nearby(bridgeRoads), MAP.bridge, 0, 'butt');
    for (const block of blocks) {
      if (block.kind !== 'bridge') continue;
      pen.fillStyle = block.z === 60 && this.bridgeUp ? HUD_COLORS.redline : MAP.bridge;
      this.rect(pen, block);
    }
    // Raised roads over all that is on the ground.
    const decks = this.nearby(deckRoads);
    this.lines(pen, decks, HUD_COLORS.dark, 7, 'round');
    this.lines(pen, decks, MAP.bridge, 0, 'round');
  }

  private rect(pen: Pen, { x, z, w, d }: { x: number; z: number; w: number; d: number }): void {
    const least = 1.5 / this.pxPerMeter;
    pen.fillRect(x - w * 0.5, z - d * 0.5, Math.max(least, w), Math.max(least, d));
  }

  private lines(pen: Pen, roads: readonly Road[], color: string, extra: number, cap: CanvasLineCap): void {
    pen.strokeStyle = color;
    pen.lineCap = cap;
    pen.lineJoin = 'round';
    for (const [ax, az, bx, bz, width] of roads) {
      pen.lineWidth = width + extra;
      pen.beginPath();
      pen.moveTo(ax, az);
      pen.lineTo(bx, bz);
      pen.stroke();
    }
  }

  /** The roads that reach onto the sheet. */
  private nearby(roads: readonly Road[] | undefined): Road[] {
    return (roads ?? []).filter(([ax, az, bx, bz, width]) => {
      const reach = HALF_M + width;
      return Math.min(ax, bx) - this.x < reach && this.x - Math.max(ax, bx) < reach && Math.min(az, bz) - this.z < reach && this.z - Math.max(az, bz) < reach;
    });
  }
}
