import type { CityMapLayout } from '@metro/sim/game/cityBake';
import { CANVAS_PX, mapPxPerMeter, type MapView } from './mapView';

/** One canvas pixel per screen pixel, so roads stay sharp at any size; drawn on in map units. `viewPx` is the map's side on screen. */
export function fitCanvas(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, viewPx: number): void {
  const side = Math.round(viewPx * Math.min(2, window.devicePixelRatio || 1));
  if (canvas.width !== side) canvas.width = canvas.height = side;
  const res = side / CANVAS_PX;
  ctx.setTransform(res, 0, 0, res, 0, 0);
}

/** The city as the big maps show it: ground, water, streets, buildings and raised roads. */
export function drawCityMap(ctx: CanvasRenderingContext2D, layout: CityMapLayout, view: Readonly<MapView>, drawbridgeOpenRatio = 0): void {
  const pxPerMeter = mapPxPerMeter(view);
  const h = layout.halfExtent;
  const minWorld = 1.1 / pxPerMeter;

  ctx.fillStyle = '#0c131d';
  ctx.fillRect(0, 0, CANVAS_PX, CANVAS_PX);

  ctx.save();
  ctx.translate(CANVAS_PX * 0.5, CANVAS_PX * 0.5);
  ctx.scale(pxPerMeter, pxPerMeter);
  ctx.translate(-view.panX, -view.panZ);

  // Dark urban base matching Simplified Street GPS palette
  ctx.fillStyle = '#18202c';
  ctx.fillRect(-h, -h, h * 2, h * 2);

  const drawRect = (x: number, z: number, w: number, d: number, yawRad = 0) => {
    if (!yawRad) {
      ctx.fillRect(x - w * 0.5, z - d * 0.5, Math.max(minWorld, w), Math.max(minWorld, d));
      return;
    }
    ctx.save();
    ctx.translate(x, z);
    ctx.rotate(-yawRad);
    ctx.fillRect(-w * 0.5, -d * 0.5, Math.max(minWorld, w), Math.max(minWorld, d));
    ctx.restore();
  };

  for (const b of layout.blocks) {
    if (b.kind === 'building' || b.kind === 'bridge') continue;
    ctx.fillStyle = b.kind === 'park' ? '#173327' : b.kind === 'water' ? '#132844' : '#212b3a';
    drawRect(b.x, b.z, b.w, b.d);
  }

  // Parks, plazas and water polygons with subtle cyan shoreline stroke
  for (const kind of ['park', 'plaza', 'water'] as const) {
    for (const a of layout.areas ?? []) {
      if (a.kind !== kind) continue;
      ctx.fillStyle = kind === 'park' ? '#173327' : kind === 'water' ? '#132844' : '#222d3c';
      ctx.beginPath();
      a.points.forEach(([x, z], i) => (i === 0 ? ctx.moveTo(x, z) : ctx.lineTo(x, z)));
      ctx.closePath();
      ctx.fill();
      if (kind === 'water') {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
        ctx.lineWidth = 1.4 / pxPerMeter;
        ctx.stroke();
      }
    }
  }

  // Cased ground streets (dark outline then slate fill)
  const roadW = 20;
  for (const [colour, extra] of [['#0d131d', 3], ['#475569', 0]] as const) {
    ctx.fillStyle = colour;
    ctx.strokeStyle = colour;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const ax of layout.avenuesX) ctx.fillRect(ax - (roadW + extra) * 0.5, -h, roadW + extra, h * 2);
    for (const sz of layout.streetsZ) ctx.fillRect(-h, sz - (roadW + extra) * 0.5, h * 2, roadW + extra);
    if (layout.pathRoads?.length) {
      for (const [ax, az, bx, bz, w] of layout.pathRoads) {
        ctx.lineWidth = w + extra;
        ctx.beginPath();
        ctx.moveTo(ax, az);
        ctx.lineTo(bx, bz);
        ctx.stroke();
      }
    }
  }

  if (layout.bridgeRoads?.length) {
    ctx.strokeStyle = '#94a3b8';
    ctx.lineCap = 'butt';
    for (const [ax, az, bx, bz, w] of layout.bridgeRoads) {
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(ax, az);
      ctx.lineTo(bx, bz);
      ctx.stroke();
    }
  }
  for (const b of layout.blocks) {
    if (b.kind !== 'bridge') continue;
    ctx.fillStyle = b.z === 60 && drawbridgeOpenRatio > 0.15 ? '#f59e0b' : '#94a3b8';
    drawRect(b.x, b.z, b.w, b.d);
  }

  // Subtle dark building blocks matching Minimap2D
  for (const b of layout.blocks) {
    if (b.kind !== 'building') continue;
    ctx.fillStyle = '#242e3d';
    drawRect(b.x, b.z, b.w, b.d, b.yawRad);
  }

  // Raised overpasses cleanly layered above ground streets
  if (layout.deckRoads?.length) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [colour, extra] of [['#0a1019', 3.4], ['#5b6a80', 0]] as const) {
      ctx.strokeStyle = colour;
      for (const [ax, az, bx, bz, w] of layout.deckRoads) {
        ctx.lineWidth = w + extra;
        ctx.beginPath();
        ctx.moveTo(ax, az);
        ctx.lineTo(bx, bz);
        ctx.stroke();
      }
    }
  }

  const el = layout.elLoopRect;
  if (el) {
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
    ctx.lineWidth = 1.2 / pxPerMeter;
    ctx.strokeRect(el.minX, el.minZ, el.maxX - el.minX, el.maxZ - el.minZ);
  }
  ctx.restore();
}
