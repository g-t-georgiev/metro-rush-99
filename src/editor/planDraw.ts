import type { Level, Material } from '@metro/content';
import { CityBake } from '@metro/sim/game/cityBake';
import { DEFAULT_CHECKPOINT_RADIUS_M } from '@metro/sim/game/missions';
import { gridStep, PlanView, visibleBounds, worldToScreen } from './viewport';

/** Which layers the plan shows. */
export interface PlanLayers {
  grid: boolean;
  ground: boolean;
  roads: boolean;
  structures: boolean;
  props: boolean;
  markers: boolean;
  zones: boolean;
  transit: boolean;
  walkers: boolean;
}

export const ALL_LAYERS: PlanLayers = {
  grid: true,
  ground: true,
  roads: true,
  structures: true,
  props: true,
  markers: true,
  zones: true,
  transit: true,
  walkers: true,
};

export interface PlanScene {
  level: Level;
  bake: CityBake;
  /** Minimap colour per material, from the theme. */
  mapColors: Record<Material, string>;
  layers: PlanLayers;
  /** The mission whose route is drawn, if any. */
  missionId?: string | null;
}

/** A mission's route: the start marker, then each checkpoint, in world metres. */
export interface MissionRoute {
  start: { x: number; z: number; yawRad: number } | null;
  checkpoints: Array<{ id: string; x: number; z: number; radius: number }>;
}


const C = {
  void: '#0b0f16',
  bounds: '#181c23',
  boundsEdge: '#334155',
  gridMinor: 'rgba(148,163,184,0.08)',
  gridMajor: 'rgba(148,163,184,0.18)',
  axis: 'rgba(245,158,11,0.35)',
  paved: '#3b4250',
  grass: '#2c5a32',
  lawn: '#356b3b',
  water: '#1d4ed8',
  road: '#262b34',
  deck: '#3b4352',
  deckEdge: '#0b0f16',
  roadLine: 'rgba(250,204,21,0.45)',
  bridge: '#94a3b8',
  drawbridge: '#f59e0b',
  prop: '#fbbf24',
  transit: 'rgba(148,163,184,0.85)',
  marker: '#22d3ee',
  start: '#4ade80',
  checkpoint: '#f472b6',
  zone: 'rgba(167,139,250,0.9)',
  label: '#e2e8f0',
};

export function missionRoute(level: Level, missionId: string): MissionRoute {
  const mission = level.missions.find((m) => m.id === missionId);
  const markers = new Map<string, { at: readonly number[]; yawRad: number; radius?: number }>();
  for (const e of level.entities) if (e.kind === 'marker') markers.set(e.id, e);
  if (!mission) return { start: null, checkpoints: [] };
  const s = markers.get(mission.start);
  return {
    start: s ? { x: s.at[0], z: s.at[2], yawRad: s.yawRad } : null,
    checkpoints: mission.checkpoints.flatMap((id) => {
      const m = markers.get(id);
      return m ? [{ id, x: m.at[0], z: m.at[2], radius: m.radius ?? DEFAULT_CHECKPOINT_RADIUS_M }] : [];
    }),
  };
}

/** Draws the level's plan into a canvas whose backing store is `dpr` × the view size. */
export function drawPlan(ctx: CanvasRenderingContext2D, view: PlanView, scene: PlanScene, dpr = 1): void {
  const { bake, level, layers } = scene;
  const s = view.pxPerM;
  const h = bake.halfExtent;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = C.void;
  ctx.fillRect(0, 0, view.width, view.height);

  // World layers, drawn in metres.
  ctx.save();
  ctx.translate(view.width / 2, view.height / 2);
  ctx.scale(s, s);
  ctx.translate(-view.cx, -view.cz);
  const px = 1 / s; // one screen pixel in metres

  ctx.fillStyle = C.bounds;
  ctx.fillRect(-h, -h, h * 2, h * 2);

  if (layers.ground) {
    ctx.fillStyle = C.paved;
    for (const r of bake.pavedRects) ctx.fillRect(r.x0, r.z0, r.x1 - r.x0, r.z1 - r.z0);
    ctx.fillStyle = C.grass;
    for (const r of bake.grassAreas) ctx.fillRect(r.x0, r.z0, r.x1 - r.x0, r.z1 - r.z0);
    ctx.fillStyle = C.lawn;
    for (const r of bake.lawns) ctx.fillRect(r.x0, r.z0, r.x1 - r.x0, r.z1 - r.z0);
    for (const b of bake.mapLayout.blocks) {
      if (b.kind !== 'park' && b.kind !== 'plaza' && b.kind !== 'water') continue;
      ctx.fillStyle = b.material ? scene.mapColors[b.material] : b.color;
      ctx.fillRect(b.x - b.w / 2, b.z - b.d / 2, b.w, b.d);
    }
    // Areas of any shape: parks and plazas, then water over them (a lake in a park).
    for (const kind of ['park', 'plaza', 'water'] as const) {
      if (kind === 'water') {
        // Sidewalks beside the path streets: over parks and plazas, under water, as in 3D.
        ctx.strokeStyle = C.paved;
        ctx.lineCap = 'round';
        const nodes = bake.roadGraph.nodes;
        for (const e of bake.sidewalkEdges) {
          ctx.lineWidth = e.halfWidth * 2;
          ctx.beginPath();
          ctx.moveTo(nodes[e.a].x, nodes[e.a].z);
          ctx.lineTo(nodes[e.b].x, nodes[e.b].z);
          ctx.stroke();
        }
      }
      for (const a of bake.mapLayout.areas) {
        if (a.kind !== kind) continue;
        ctx.fillStyle = scene.mapColors[a.material] ?? a.color;
        tracePolygon(ctx, a.points);
        ctx.fill();
      }
    }
    if (bake.river) {
      const r = bake.river;
      ctx.fillStyle = scene.mapColors.water ?? C.water;
      ctx.fillRect(r.x - r.width / 2, -r.halfLength, r.width, r.halfLength * 2);
    }
  }

  if (layers.grid) drawGrid(ctx, view, h, px);

  if (layers.roads) {
    const nodes = bake.roadGraph.nodes;
    // Each stretch at its own width (grid roads 20 m, paths as drawn); raised ones over the rest.
    const edges = (bake.roadGraph.edges ?? []).filter((e) => nodes[e.a]?.neighbors.includes(e.b));
    const deck = (e: (typeof edges)[number]) => Math.max(nodes[e.a].y ?? 0, nodes[e.b].y ?? 0) > 0.3;
    const strokeEdges = (list: typeof edges, extra: number) => {
      for (const e of list) {
        ctx.lineWidth = e.halfWidth * 2 + extra;
        ctx.beginPath();
        ctx.moveTo(nodes[e.a].x, nodes[e.a].z);
        ctx.lineTo(nodes[e.b].x, nodes[e.b].z);
        ctx.stroke();
      }
    };
    ctx.lineCap = 'round';
    ctx.strokeStyle = C.road;
    strokeEdges(edges.filter((e) => !deck(e)), 0);
    ctx.strokeStyle = C.deckEdge;
    strokeEdges(edges.filter(deck), 2);
    ctx.strokeStyle = C.deck;
    strokeEdges(edges.filter(deck), 0);
    ctx.beginPath();
    for (const e of edges) {
      ctx.moveTo(nodes[e.a].x, nodes[e.a].z);
      ctx.lineTo(nodes[e.b].x, nodes[e.b].z);
    }
    if (s > 0.6) {
      ctx.strokeStyle = C.roadLine;
      ctx.lineWidth = Math.max(0.3, px);
      ctx.setLineDash([3, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.fillStyle = C.bridge;
    for (const b of bake.bridges) ctx.fillRect(b.x - b.lengthM / 2, b.z - b.widthM / 2, b.lengthM, b.widthM);
    // Bridges over water of any shape, along their roads.
    ctx.strokeStyle = C.bridge;
    ctx.lineCap = 'butt';
    for (const [ax, az, bx, bz, w] of bake.mapLayout.bridgeRoads) {
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(ax, az);
      ctx.lineTo(bx, bz);
      ctx.stroke();
    }
    if (bake.drawbridge) {
      const d = bake.drawbridge;
      ctx.fillStyle = C.drawbridge;
      ctx.fillRect(d.x - d.halfSpan, d.z - d.width / 2, d.halfSpan * 2, d.width);
    }
  }

  if (layers.structures) {
    for (const p of bake.pieces) {
      const [w, , d] = p.size;
      ctx.save();
      ctx.translate(p.x, p.z);
      ctx.rotate(-p.yawRad);
      const [r, g, b, a] = p.tint;
      const base = scene.mapColors[p.material];
      ctx.fillStyle = base ?? `rgba(${r * 255},${g * 255},${b * 255},${a})`;
      ctx.globalAlpha = p.circuitOnly ? 0.45 : 1;
      ctx.fillRect(-w / 2, -d / 2, w, d);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = 'rgba(15,23,42,0.9)';
      ctx.lineWidth = px;
      if (p.circuitOnly) ctx.setLineDash([4 * px, 3 * px]);
      ctx.strokeRect(-w / 2, -d / 2, w, d);
      ctx.setLineDash([]);
      if (p.builder === 'ramp') {
        // An arrow up the ramp (local -z is its high end's direction of travel).
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = Math.max(px * 1.5, w * 0.06);
        ctx.beginPath();
        ctx.moveTo(0, d * 0.35);
        ctx.lineTo(0, -d * 0.35);
        ctx.moveTo(-w * 0.2, -d * 0.15);
        ctx.lineTo(0, -d * 0.35);
        ctx.lineTo(w * 0.2, -d * 0.15);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  if (layers.props) {
    ctx.fillStyle = C.prop;
    for (const p of bake.props) {
      const r = Math.max(p.radius, 2 * px);
      ctx.beginPath();
      ctx.arc(p.x, p.z, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  if (layers.transit && bake.transit) {
    const t = bake.transit;
    ctx.strokeStyle = C.transit;
    ctx.lineWidth = Math.max(2 * px, 3);
    ctx.setLineDash([8, 5]);
    ctx.strokeRect(t.minX, t.minZ, t.maxX - t.minX, t.maxZ - t.minZ);
    ctx.setLineDash([]);
    ctx.fillStyle = C.transit;
    for (const [x, z] of t.pillars) ctx.fillRect(x - 1.2, z - 1.2, 2.4, 2.4);
  }

  if (layers.zones) {
    ctx.strokeStyle = C.zone;
    ctx.lineWidth = 2 * px;
    ctx.setLineDash([6 * px, 4 * px]);
    for (const e of level.entities) {
      if (e.kind !== 'zone') continue;
      const [x0, z0, x1, z1] = e.rect;
      ctx.strokeRect(x0, z0, x1 - x0, z1 - z0);
    }
    ctx.setLineDash([]);
  }

  if (layers.walkers) {
    ctx.strokeStyle = 'rgba(56,189,248,0.8)';
    ctx.lineWidth = Math.max(1.5 * px, 1);
    ctx.setLineDash([2 * px, 3 * px]);
    ctx.beginPath();
    for (const [ax, az, bx, bz] of level.population.pedestrians?.paths ?? []) {
      ctx.moveTo(ax, az);
      ctx.lineTo(bx, bz);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  const route = scene.missionId ? missionRoute(level, scene.missionId) : null;
  if (route && route.start) {
    ctx.strokeStyle = C.checkpoint;
    ctx.lineWidth = 2.5 * px;
    ctx.setLineDash([10 * px, 6 * px]);
    ctx.beginPath();
    ctx.moveTo(route.start.x, route.start.z);
    for (const c of route.checkpoints) ctx.lineTo(c.x, c.z);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const c of route.checkpoints) {
      ctx.fillStyle = 'rgba(244,114,182,0.18)';
      ctx.beginPath();
      ctx.arc(c.x, c.z, c.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();

  // Screen-space overlays: markers, labels.
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.font = '600 11px "JetBrains Mono", monospace';
  ctx.textBaseline = 'middle';

  if (layers.zones && s > 0.25) {
    ctx.fillStyle = C.zone;
    for (const e of level.entities) {
      if (e.kind !== 'zone') continue;
      const p = worldToScreen(view, e.rect[0], e.rect[1]);
      ctx.fillText(`${e.zone}`, p.x + 4, p.y + 9);
    }
  }

  if (layers.markers) {
    const starts = new Set(level.missions.map((m) => m.start));
    const checkpoints = new Set(level.missions.flatMap((m) => m.checkpoints));
    for (const e of level.entities) {
      if (e.kind !== 'marker') continue;
      const p = worldToScreen(view, e.at[0], e.at[2]);
      const color = starts.has(e.id) ? C.start : checkpoints.has(e.id) ? C.checkpoint : C.marker;
      ctx.fillStyle = color;
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Facing: a car at yaw h drives toward (sin h, -cos h).
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + Math.sin(e.yawRad) * 14, p.y - Math.cos(e.yawRad) * 14);
      ctx.stroke();
      // All labels once zoomed in; before that only the shown mission's, so they don't pile up.
      const onRoute = !!route && (route.checkpoints.some((c) => c.id === e.id) || scene.level.missions.find((m) => m.id === scene.missionId)?.start === e.id);
      if (s > 1.6 || onRoute) {
        ctx.fillStyle = C.label;
        ctx.fillText(e.label ?? e.id, p.x + 9, p.y);
      }
    }
  }

  if (route) {
    ctx.font = '700 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    route.checkpoints.forEach((c, i) => {
      const p = worldToScreen(view, c.x, c.z);
      ctx.fillStyle = C.checkpoint;
      ctx.beginPath();
      ctx.arc(p.x, p.y - 16, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#0f172a';
      ctx.fillText(String(i + 1), p.x, p.y - 16);
    });
    ctx.textAlign = 'start';
  }
}

function drawGrid(ctx: CanvasRenderingContext2D, view: PlanView, h: number, px: number): void {
  const step = gridStep(view.pxPerM);
  const major = step * 5;
  const vb = visibleBounds(view);
  const x0 = Math.floor(vb.minX / step) * step;
  const z0 = Math.floor(vb.minZ / step) * step;
  ctx.lineWidth = px;
  for (const [style, filter] of [
    [C.gridMinor, (v: number) => !isMultiple(v, major)],
    [C.gridMajor, (v: number) => isMultiple(v, major) && v !== 0],
  ] as const) {
    ctx.strokeStyle = style;
    ctx.beginPath();
    for (let x = x0; x <= vb.maxX; x += step) {
      if (!filter(x)) continue;
      ctx.moveTo(x, vb.minZ);
      ctx.lineTo(x, vb.maxZ);
    }
    for (let z = z0; z <= vb.maxZ; z += step) {
      if (!filter(z)) continue;
      ctx.moveTo(vb.minX, z);
      ctx.lineTo(vb.maxX, z);
    }
    ctx.stroke();
  }
  ctx.strokeStyle = C.axis;
  ctx.beginPath();
  ctx.moveTo(0, -h);
  ctx.lineTo(0, h);
  ctx.moveTo(-h, 0);
  ctx.lineTo(h, 0);
  ctx.stroke();
  ctx.strokeStyle = C.boundsEdge;
  ctx.lineWidth = 2 * px;
  ctx.strokeRect(-h, -h, h * 2, h * 2);
}

function isMultiple(v: number, step: number): boolean {
  const r = Math.abs(v / step - Math.round(v / step));
  return r < 1e-6;
}

function tracePolygon(ctx: CanvasRenderingContext2D, points: ReadonlyArray<readonly [number, number]>): void {
  ctx.beginPath();
  points.forEach(([x, z], i) => (i === 0 ? ctx.moveTo(x, z) : ctx.lineTo(x, z)));
  ctx.closePath();
}
