import { type Level, type Material, stopsOf } from '@metro/content';
import { CityBake } from '@metro/sim/game/cityBake';
import type { missionExtras, PlanGate } from './gateEdits';
import { DEFAULT_CHECKPOINT_RADIUS_M } from '@metro/sim/game/missions';
import {
  solveMissionRibbon,
  solveSpeedProfile,
  TrackRibbon,
  TrackSpeedProfile,
} from '@metro/sim/sim/racingLine';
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
  /** The step whose places are being picked: those of the others are drawn faint. */
  step?: number;
  /** That mission's race gates, in order, as the game works them out. */
  gates?: readonly PlanGate[];
  /** Its slalom and pit gates. */
  extras?: ReturnType<typeof missionExtras>;
  /** Draws 160 m streaming grid cells for world-partition budget inspection. */
  showStreamingCells?: boolean;
  /** Draws the solved Outside-Apex-Outside TrackRibbon and braking zones for the selected mission. */
  showRacingLine?: boolean;
}

const racingLineCache = new WeakMap<CityBake, Map<string, { ribbon: TrackRibbon; profile: TrackSpeedProfile }>>();

function getEditorRacingLine(
  bake: CityBake,
  missionId: string,
  closed: boolean,
  start: { x: number; z: number },
  checkpoints: ReadonlyArray<{ x: number; z: number }>,
): { ribbon: TrackRibbon; profile: TrackSpeedProfile } | null {
  if (checkpoints.length === 0 || bake.roadGraph.nodes.length === 0) return null;
  let perBake = racingLineCache.get(bake);
  if (!perBake) {
    perBake = new Map();
    racingLineCache.set(bake, perBake);
  }
  const key = `${missionId}:${closed ? 'c' : 'o'}`;
  const hit = perBake.get(key);
  if (hit) return hit;

  const ribbon = solveMissionRibbon(bake.roadGraph, start, checkpoints, {
    closed,
    roadGraph: bake.roadGraph,
    stepM: 10,
  });
  const profile = solveSpeedProfile(ribbon, {
    topSpeedMs: 48,
    mu: 1.05,
    brakeDecelMs2: 11.5,
  });
  const entry = { ribbon, profile };
  perBake.set(key, entry);
  return entry;
}

/** A mission's route: the start marker, then each checkpoint, in world metres. */
export interface MissionRoute {
  start: { x: number; z: number; y: number; yawRad: number } | null;
  checkpoints: Array<{ id: string; x: number; z: number; y: number; yawRad: number; radius: number; step?: number; label: string }>;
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
  shortcut: 'rgb(163,113,60)',
  prop: '#fbbf24',
  transit: 'rgba(148,163,184,0.85)',
  marker: '#22d3ee',
  start: '#4ade80',
  checkpoint: '#f472b6',
  pit: '#60a5fa',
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
    start: s ? { x: s.at[0], z: s.at[2], y: s.at[1], yawRad: s.yawRad } : null,
    checkpoints: [
      ...mission.checkpoints.map((id, i) => ({ id, label: String(i + 1) })),
      ...(mission.steps ?? []).flatMap((s, step) => s.goals.flatMap(stopsOf).map((id, i) => ({ id, step, label: `${step + 1}.${i + 1}` }))),
    ].flatMap((stop) => {
      const m = markers.get(stop.id);
      return m ? [{ ...stop, x: m.at[0], z: m.at[2], y: m.at[1], yawRad: m.yawRad, radius: m.radius ?? DEFAULT_CHECKPOINT_RADIUS_M }] : [];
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
    // Ways across open ground: only racers and chasing cops know them.
    ctx.strokeStyle = C.shortcut;
    for (const { points } of bake.shortcuts) {
      for (let i = 1; i < points.length; i++) {
        ctx.lineWidth = (points[i - 1].widthM + points[i].widthM) / 2;
        ctx.beginPath();
        ctx.moveTo(points[i - 1].x, points[i - 1].z);
        ctx.lineTo(points[i].x, points[i].z);
        ctx.stroke();
      }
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
    for (const sz of level.surfaceZones ?? []) {
      ctx.fillStyle = 'rgba(245, 158, 11, 0.16)';
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
      if (sz.rect) {
        const [x0, z0, x1, z1] = sz.rect;
        ctx.fillRect(x0, z0, x1 - x0, z1 - z0);
        ctx.strokeRect(x0, z0, x1 - x0, z1 - z0);
      } else if (sz.points && sz.points.length >= 3) {
        tracePolygon(ctx, sz.points);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
  }

  if (scene.showStreamingCells) {
    const cellM = 160;
    const minC = Math.floor(-h / cellM) * cellM;
    const maxC = Math.ceil(h / cellM) * cellM;
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.42)';
    ctx.lineWidth = 1.5 * px;
    ctx.setLineDash([8 * px, 6 * px]);
    ctx.beginPath();
    for (let x = minC; x <= maxC; x += cellM) {
      ctx.moveTo(x, -h);
      ctx.lineTo(x, h);
    }
    for (let z = minC; z <= maxC; z += cellM) {
      ctx.moveTo(-h, z);
      ctx.lineTo(h, z);
    }
    ctx.stroke();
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
  const routeMission = scene.missionId ? level.missions.find((m) => m.id === scene.missionId) : undefined;
  const isCircuit = routeMission?.kind === 'circuit';
  if (route && route.start) {
    ctx.strokeStyle = C.checkpoint;
    ctx.lineWidth = 2.5 * px;
    ctx.setLineDash([10 * px, 6 * px]);
    ctx.beginPath();
    ctx.moveTo(route.start.x, route.start.z);
    for (const c of route.checkpoints) ctx.lineTo(c.x, c.z);
    if (isCircuit && route.checkpoints.length > 0) ctx.lineTo(route.start.x, route.start.z);
    ctx.stroke();
    ctx.setLineDash([]);

    // Directional chevrons along each route leg.
    const legs: Array<[number, number, number, number]> = [];
    let prevPt = { x: route.start.x, z: route.start.z };
    for (const c of route.checkpoints) {
      legs.push([prevPt.x, prevPt.z, c.x, c.z]);
      prevPt = c;
    }
    if (isCircuit && route.checkpoints.length > 0) legs.push([prevPt.x, prevPt.z, route.start.x, route.start.z]);
    ctx.strokeStyle = C.checkpoint;
    ctx.lineWidth = 2 * px;
    for (const [ax, az, bx, bz] of legs) {
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 12 * px) continue;
      const ux = (bx - ax) / len;
      const uz = (bz - az) / len;
      const mx = (ax + bx) * 0.5;
      const mz = (az + bz) * 0.5;
      const sz = Math.min(len * 0.2, Math.max(4, 7 * px));
      ctx.beginPath();
      ctx.moveTo(mx - ux * sz - uz * sz * 0.65, mz - uz * sz + ux * sz * 0.65);
      ctx.lineTo(mx + ux * sz * 0.4, mz + uz * sz * 0.4);
      ctx.lineTo(mx - ux * sz + uz * sz * 0.65, mz - uz * sz - ux * sz * 0.65);
      ctx.stroke();
    }

    // Gate footprint ring + the gate's line across the road + the way through it.
    route.checkpoints.forEach((c, i) => {
      const g = scene.gates?.[i];
      ctx.fillStyle = 'rgba(244,114,182,0.16)';
      ctx.strokeStyle = C.checkpoint;
      ctx.lineWidth = 2 * px;
      ctx.beginPath();
      ctx.arc(c.x, c.z, c.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      if (!g) return;
      const { nx: fx, nz: fz, halfM } = g;
      ctx.lineWidth = 3 * px;
      ctx.beginPath();
      ctx.moveTo(c.x - fz * halfM, c.z + fx * halfM);
      ctx.lineTo(c.x + fz * halfM, c.z - fx * halfM);
      ctx.stroke();
      ctx.lineWidth = 2 * px;
      ctx.beginPath();
      ctx.moveTo(c.x, c.z);
      ctx.lineTo(c.x + fx * Math.max(c.radius * 0.85, 8 * px), c.z + fz * Math.max(c.radius * 0.85, 8 * px));
      ctx.stroke();
    });

    ctx.lineWidth = 2 * px;
    for (const { x, z, nx, nz, halfM } of scene.extras?.slalom ?? []) {
      ctx.beginPath();
      ctx.moveTo(x - nz * halfM, z + nx * halfM);
      ctx.lineTo(x + nz * halfM, z - nx * halfM);
      ctx.stroke();
    }
    ctx.strokeStyle = C.pit;
    for (const { x, z, radius } of scene.extras?.pits ?? []) {
      ctx.beginPath();
      ctx.arc(x, z, radius, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (scene.showRacingLine && scene.missionId) {
      const mDef = routeMission;
      const solved = getEditorRacingLine(
        bake,
        scene.missionId,
        mDef?.kind === 'circuit',
        route.start,
        route.checkpoints,
      );
      if (solved && solved.ribbon.samples.length >= 2) {
        const { ribbon, profile } = solved;
        const samples = ribbon.samples;
        // Corridor boundaries
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
        ctx.lineWidth = Math.max(1.2 * px, 0.55);
        ctx.setLineDash([4 * px, 4 * px]);
        for (const sign of [-1, 1] as const) {
          ctx.beginPath();
          for (let i = 0; i < samples.length; i++) {
            const sp = samples[i];
            const dist = sign < 0 ? -Math.max(0.5, sp.leftBoundM - 1.65) : Math.max(0.5, sp.rightBoundM - 1.65);
            const wx = sp.cx + sp.nx * dist;
            const wz = sp.cz + sp.nz * dist;
            if (i === 0) ctx.moveTo(wx, wz);
            else ctx.lineTo(wx, wz);
          }
          if (ribbon.closed) ctx.closePath();
          ctx.stroke();
        }
        ctx.setLineDash([]);

        // Optimal Outside -> Apex -> Outside racing line colored by braking zones vs. full throttle
        ctx.lineWidth = Math.max(2.6 * px, 1.4);
        ctx.lineCap = 'round';
        for (let i = 0; i < samples.length; i++) {
          if (!ribbon.closed && i === samples.length - 1) break;
          const a = samples[i];
          const b = samples[(i + 1) % samples.length];
          const braking = profile.brakingZone[i] === 1;
          const slowApex = profile.curvatureSpeeds[i] < 24;
          ctx.strokeStyle = braking ? '#f43f5e' : slowApex ? '#f59e0b' : '#22c55e';
          ctx.beginPath();
          ctx.moveTo(a.rx, a.rz);
          ctx.lineTo(b.rx, b.rz);
          ctx.stroke();
        }
      }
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
    const starts = new Set(level.missions.flatMap((m) => [m.start, ...(m.steps ?? []).flatMap((step) => step.start ?? [])]));
    const checkpoints = new Set(level.missions.flatMap((m) => [...m.checkpoints, ...(m.steps ?? []).flatMap((step) => step.goals.flatMap(stopsOf))]));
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
      // Facing: a car at yaw h drives toward (-sin h, -cos h). A checkpoint's own facing means nothing: its gate has one.
      if (starts.has(e.id) || !checkpoints.has(e.id)) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - Math.sin(e.yawRad) * 14, p.y - Math.cos(e.yawRad) * 14);
        ctx.stroke();
      }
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
    if (route.start) {
      const ps = worldToScreen(view, route.start.x, route.start.z);
      ctx.fillStyle = C.start;
      ctx.beginPath();
      ctx.arc(ps.x, ps.y - 16, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#0f172a';
      ctx.fillText('S', ps.x, ps.y - 16);
    }
    for (const c of route.checkpoints) {
      const p = worldToScreen(view, c.x, c.z);
      ctx.globalAlpha = scene.step === undefined || c.step === scene.step ? 1 : 0.35;
      ctx.fillStyle = C.checkpoint;
      ctx.beginPath();
      ctx.arc(p.x, p.y - 16, c.step === undefined ? 8 : 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#0f172a';
      ctx.fillText(c.label, p.x, p.y - 16);
      if (Math.abs(c.y) >= 0.5) {
        ctx.fillStyle = '#fcd34d';
        ctx.fillText(`+${c.y.toFixed(0)}m`, p.x, p.y + 15);
      }
    }
    ctx.globalAlpha = 1;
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
