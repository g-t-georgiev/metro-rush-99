import { ReactNode, useEffect, useRef, useState } from 'react';
import { mat4, quat } from '@metro/sim/engine/math';
import { createBoxMesh } from '../engine/mesh';
import { GPUMesh, RenderItem, WebGL2Renderer } from '../engine/renderer';
import type { SplinePoint } from '@metro/sim/engine/spline';
import { Camera } from '@metro/sim/engine/scene';
import { createProceduralTextures } from '../engine/textures';
import type { CityBake } from '@metro/sim/game/cityBake';
import { CityWorld, createCitySim, createCityWorld } from '../game/cityBuilder';
import { DRAW_DISTANCE } from '../game/content/drawDistance';
import { themeAtmosphere, themeGrade, themeTextureLooks } from '../game/content/themeLooks';
import { getTheme, themeMapColors } from '@metro/sim/game/content/themes';
import { EntityOutline, pickEntity3D } from './entityPick';
import { placeBar, shapeCorners } from './SelectionBar';
import { arrowEnd, dragTarget, gizmoLayout, GizmoLayout, GizmoPart, hitGizmo, ringPoints } from './gizmo';
import {
  fitOrbit,
  orbitBy,
  orbitEye,
  OrbitView,
  panOrbit,
  Point3,
  projectPoint,
  pxPerMetreAt,
  Ray,
  rayGround,
  viewRay,
  zoomOrbit,
} from './orbit';

const FOV_DEG = 55;
/** Radians of turn per pixel dragged. */
const ORBIT_RATE = 0.006;
/** A press that moves less than this is a click. */
const CLICK_SLOP_PX = 5;
/** Wait this long after the last edit before rebuilding the city. */
const REBUILD_DELAY_MS = 120;

/** What is selected, as the gizmo needs it: its middle, and whether it turns. */
export interface PreviewSelection {
  indices: readonly number[];
  x: number;
  z: number;
  canRotate: boolean;
}

export interface Preview3DProps {
  bake: CityBake | null;
  /** Ways across open ground, drawn as bands over it: the game never shows them. */
  shortcuts: ReadonlyArray<readonly SplinePoint[]>;
  themeId: string;
  outlines: readonly EntityOutline[];
  selection: PreviewSelection | null;
  /** The selection's outlines: during a drag where it would land, as the city is rebuilt only after the drop. */
  picked: readonly EntityOutline[];
  /** The buttons that stand by the selection. */
  bar: ReactNode;
  /** The selection was picked up: it follows the pointer, and a click puts it down. */
  carrying: boolean;
  /** Bumped to frame the whole level again. */
  fitKey: number;
  /** `add` (Shift) adds it to what is selected, or takes it out; `ray` is the click itself. */
  onSelect: (index: number | null, add: boolean, ray: Ray) => void;
  /** The selection's middle is dragged to (x, z). */
  onMove: (x: number, z: number) => void;
  /** The selection is turned to face (dx, dz) from its middle. */
  onTurn: (dx: number, dz: number) => void;
  /** The drag is over: keep what it did, or put it back. */
  onDrop: (keep: boolean) => void;
  /** Optional spline points `[x, z, y?]` to fly along at 200 mph (~89.4 m/s). */
  flyThroughPath?: ReadonlyArray<readonly number[]> | null;
  onStopFlyThrough?: () => void;
}

interface Scene {
  renderer: WebGL2Renderer;
  city: CityWorld;
  box: GPUMesh;
  white: WebGLTexture;
}

type Drag =
  /** `pick` is what a click (a press that barely moves) selects. */
  | { mode: 'orbit' | 'pan'; lastX: number; lastY: number; downX: number; downY: number; pick?: number | null; add?: boolean }
  | { mode: 'x' | 'z' | 'free'; start: { x: number; z: number }; grab: { x: number; z: number }; pick?: number; downX: number; downY: number }
  | { mode: 'rotate'; center: { x: number; z: number } };

const PICKED_COLOR: [number, number, number] = [0.96, 0.62, 0.04];
const HOVER_COLOR: [number, number, number] = [0.89, 0.91, 0.94];
const COLORS: Record<GizmoPart, [number, number, number]> = {
  x: [0.94, 0.27, 0.27],
  z: [0.23, 0.51, 0.96],
  rotate: [0.96, 0.62, 0.04],
  free: [0.98, 0.98, 0.98],
};

/**
 * The level in 3D, built by the game's own city builder and renderer from
 * the editor's bake. Drag to orbit, right-drag (or Shift-drag) to pan, wheel
 * to zoom; click to select; the gizmo moves along x or z, drags freely, or
 * turns the selection.
 */
export function Preview3D({
  bake,
  shortcuts,
  themeId,
  outlines,
  selection,
  picked,
  bar,
  carrying,
  fitKey,
  onSelect,
  onMove,
  onTurn,
  onDrop,
  flyThroughPath,
  onStopFlyThrough,
}: Preview3DProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scene = useRef<Scene | null>(null);
  const camera = useRef(new Camera());
  const [view, setView] = useState<OrbitView>(() => fitOrbit(bake?.halfExtent ?? 320, FOV_DEG));
  const [hover, setHover] = useState<GizmoPart | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [size, setSize] = useState({ w: 1, h: 1 });
  const [built, setBuilt] = useState(0);
  const drag = useRef<Drag | null>(null);
  const frame = useRef(0);

  // Latest props for the pointer handlers, which are bound once.
  const latest = useRef({ view, selection, outlines, onSelect, onMove, onTurn, onDrop, size, carrying });
  latest.current = { view, selection, outlines, onSelect, onMove, onTurn, onDrop, size, carrying };

  const halfExtent = bake?.halfExtent ?? 320;
  useEffect(() => {
    setView(fitOrbit(halfExtent, FOV_DEG));
  }, [fitKey, halfExtent]);

  // Keep the canvas sized to its box.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver(() => {
      const r = canvas.getBoundingClientRect();
      setSize({ w: Math.max(1, r.width), h: Math.max(1, r.height) });
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  // (Re)build the city on the GPU when the bake or theme changes.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !bake) return;
    const t = setTimeout(() => {
      try {
        scene.current?.renderer.dispose();
        scene.current = null;
        const theme = getTheme(themeId);
        const renderer = new WebGL2Renderer(canvas);
        renderer.fogEnabled = false;
        renderer.atmosphere = themeAtmosphere(theme);
        renderer.grade = themeGrade(theme);
        renderer.drawLimits = DRAW_DISTANCE;
        renderer.applyEnvironment('noon', 'clear');
        renderer.fog = { ...renderer.fog, near: 4000, far: 6000 };
        const textures = createProceduralTextures(renderer.gl, themeTextureLooks(theme));
        renderer.adoptTextures(Object.values(textures));
        const city = createCityWorld(renderer, textures, createCitySim(bake), themeMapColors(theme));
        city.updateDynamicWorld(0);
        city.updateVisuals(0);
        city.updatePropInstances(1);
        const box = renderer.uploadMesh(createBoxMesh(1, 1, 1));
        scene.current = { renderer, city, box, white: textures.white };
        setFailed(null);
        setBuilt((n) => n + 1);
      } catch (err) {
        setFailed(err instanceof Error ? err.message : String(err));
      }
    }, scene.current ? REBUILD_DELAY_MS : 0);
    return () => clearTimeout(t);
  }, [bake, themeId]);

  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      scene.current?.renderer.dispose();
      scene.current = null;
    },
    [],
  );

  const gizmo: GizmoLayout | null = selection ? gizmoLayout(selection.x, selection.z, view.distance, selection.canRotate) : null;
  const activePart = drag.current && drag.current.mode !== 'orbit' && drag.current.mode !== 'pan' ? drag.current.mode : hover;

  // Draw whenever anything visible changes, or run 200 mph spline sightline fly-through.
  useEffect(() => {
    if (flyThroughPath && flyThroughPath.length >= 2) {
      const segLens: number[] = [0];
      let totalLen = 0;
      for (let i = 1; i < flyThroughPath.length; i++) {
        totalLen += Math.hypot(
          flyThroughPath[i][0] - flyThroughPath[i - 1][0],
          flyThroughPath[i][1] - flyThroughPath[i - 1][1],
        );
        segLens.push(totalLen);
      }
      if (totalLen < 1) return;
      const sampleAtDist = (d: number) => {
        const clamped = ((d % totalLen) + totalLen) % totalLen;
        let idx = 0;
        while (idx + 1 < segLens.length && segLens[idx + 1] < clamped) idx++;
        const a = flyThroughPath[idx];
        const b = flyThroughPath[Math.min(flyThroughPath.length - 1, idx + 1)];
        const span = Math.max(0.01, segLens[idx + 1] - segLens[idx]);
        const t = Math.max(0, Math.min(1, (clamped - segLens[idx]) / span));
        return {
          x: a[0] + (b[0] - a[0]) * t,
          z: a[1] + (b[1] - a[1]) * t,
          y: (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * t,
        };
      };
      const startMs = performance.now();
      const SPEED_200MPH_MS = 89.4;
      const stepFly = (now: number) => {
        const s = scene.current;
        if (s) {
          const dist = ((now - startMs) / 1000) * SPEED_200MPH_MS;
          const p = sampleAtDist(dist);
          const ahead = sampleAtDist(dist + Math.min(32, totalLen * 0.25));
          const cam = camera.current;
          cam.position.x = p.x;
          cam.position.y = p.y + 2.4;
          cam.position.z = p.z;
          cam.target.x = ahead.x;
          cam.target.y = ahead.y + 1.4;
          cam.target.z = ahead.z;
          cam.fovDeg = 68;
          cam.near = 0.5;
          cam.far = 4000;
          cam.aspect = size.w / size.h;
          cam.updateMatrices();
          s.renderer.resize(size.w, size.h);
          const c = s.city;
          const items = c.circuitActive ? [...c.staticRenderItems, ...c.circuitRenderItems] : c.staticRenderItems;
          s.renderer.renderFrame(cam, items, c.batches);
          s.renderer.present();
        }
        frame.current = requestAnimationFrame(stepFly);
      };
      frame.current = requestAnimationFrame(stepFly);
      return () => cancelAnimationFrame(frame.current);
    }

    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const s = scene.current;
      if (!s) return;
      const cam = camera.current;
      const eye = orbitEye(view);
      cam.position.x = eye.x;
      cam.position.y = eye.y;
      cam.position.z = eye.z;
      cam.target.x = view.x;
      cam.target.y = 0;
      cam.target.z = view.z;
      cam.fovDeg = FOV_DEG;
      cam.near = Math.max(0.5, view.distance / 400);
      cam.far = view.distance * 4 + 2000;
      cam.aspect = size.w / size.h;
      cam.updateMatrices();
      s.renderer.resize(size.w, size.h);
      const c = s.city;
      const items = c.circuitActive ? [...c.staticRenderItems, ...c.circuitRenderItems] : c.staticRenderItems;
      s.renderer.renderFrame(cam, items, c.batches);
      const over = outlines[hovered ?? -1];
      const marks = [
        ...shortcutItems(s, shortcuts),
        ...(over && !picked.some((o) => o.index === over.index) ? edgeItems(s, [over], view.distance, HOVER_COLOR) : []),
        ...edgeItems(s, picked, view.distance, PICKED_COLOR),
        ...(gizmo && !carrying ? gizmoItems(s, gizmo, activePart) : []),
      ];
      if (marks.length > 0) s.renderer.renderOverlay(cam, marks);
      s.renderer.present();
      // The buttons stand by the selection's box on screen.
      if (barRef.current) {
        const pts = picked.flatMap((o) =>
          o.shapes.flatMap((sh) => shapeCorners(sh, 1).flatMap(([x, z]) => [0, o.height].flatMap((y) => projectPoint(cam.viewProjMatrix, { x, y, z }, size.w, size.h) ?? []))),
        );
        const xs = pts.map((p) => p.x);
        const ys = pts.map((p) => p.y);
        const at = pts.length > 0 ? placeBar({ x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }, size.w, size.h, false) : null;
        barRef.current.style.visibility = at ? 'visible' : 'hidden';
        if (at) barRef.current.style.transform = `translate(${at.x}px, ${at.y}px)`;
      }
      // Where the gizmo's handles are on screen, for browser tests.
      const canvas = canvasRef.current;
      if (canvas) {
        const at = (p: Point3) => projectPoint(cam.viewProjMatrix, p, size.w, size.h);
        canvas.dataset.gizmo = gizmo
          ? JSON.stringify({ center: at(gizmo.center), x: at(arrowEnd(gizmo, 'x')), z: at(arrowEnd(gizmo, 'z')), ring: gizmo.canRotate ? at(ringPoints(gizmo)[18]) : null })
          : '';
      }
    });
  }, [view, size, built, gizmo?.center.x, gizmo?.center.z, gizmo?.size, gizmo?.canRotate, picked, hovered, outlines, shortcuts, carrying, bar !== null, activePart, flyThroughPath]);

  /** Pointer position as a ray, and in viewport pixels. */
  const pointer = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const { view: v, size: sz } = latest.current;
    const ray = viewRay(v, FOV_DEG, sz.w / sz.h, (px / sz.w) * 2 - 1, 1 - (py / sz.h) * 2);
    return { px, py, ray };
  };
  const project = (p: Point3) => projectPoint(camera.current.viewProjMatrix, p, latest.current.size.w, latest.current.size.h);
  const gizmoNow = () => {
    const { selection: sel, view: v } = latest.current;
    return sel ? gizmoLayout(sel.x, sel.z, v.distance, sel.canRotate) : null;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const { px, py, ray } = pointer(e);
    const still = { lastX: e.clientX, lastY: e.clientY, downX: e.clientX, downY: e.clientY };
    const { selection: sel, outlines: outs } = latest.current;
    const under = () => pickEntity3D(outs, ray, (d) => pxPerMetreAt(d, latest.current.size.h, FOV_DEG));
    if (e.button === 2 || e.button === 1 || (e.button === 0 && e.shiftKey)) {
      drag.current = e.button === 0 ? { mode: 'pan', ...still, pick: under(), add: true } : { mode: 'pan', ...still };
      return;
    }
    if (e.button !== 0) return;
    if (latest.current.carrying) {
      const to = rayGround(ray, 0);
      if (to) latest.current.onMove(to.x, to.z);
      latest.current.onDrop(true);
      return;
    }
    const g = gizmoNow();
    const part = g ? hitGizmo(g, project, px, py) : null;
    const ground = rayGround(ray, g?.center.y ?? 0);
    if (sel && part && ground) {
      drag.current =
        part === 'rotate'
          ? { mode: 'rotate', center: { x: sel.x, z: sel.z } }
          : { mode: part, start: { x: sel.x, z: sel.z }, grab: ground, downX: e.clientX, downY: e.clientY };
      return;
    }
    const hit = under();
    const flat = rayGround(ray, 0);
    // Grabbing the selected thing drags it over the ground, like the plan's select tool.
    if (hit !== null && flat && sel?.indices.includes(hit)) {
      drag.current = { mode: 'free', start: { x: sel.x, z: sel.z }, grab: flat, pick: hit, downX: e.clientX, downY: e.clientY };
      return;
    }
    // Anything else orbits; a click without dragging selects what is under it.
    drag.current = { mode: 'orbit', ...still, pick: hit };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    const { size: sz, onMove: move, onTurn: turn } = latest.current;
    if (!d) {
      const g = gizmoNow();
      const { px, py, ray } = pointer(e);
      if (latest.current.carrying) {
        const to = rayGround(ray, 0);
        if (to) move(to.x, to.z);
        return;
      }
      const part = g ? hitGizmo(g, project, px, py) : null;
      setHover(part);
      setHovered(part ? null : pickEntity3D(latest.current.outlines, ray, (m) => pxPerMetreAt(m, sz.h, FOV_DEG)));
      return;
    }
    if ('lastX' in d) {
      const dx = e.clientX - d.lastX;
      const dy = e.clientY - d.lastY;
      d.lastX = e.clientX;
      d.lastY = e.clientY;
      const orbit = d.mode === 'orbit';
      setView((v) => (orbit ? orbitBy(v, -dx * ORBIT_RATE, dy * ORBIT_RATE) : panOrbit(v, dx, dy, sz.h, FOV_DEG)));
      return;
    }
    const { ray } = pointer(e);
    const ground = rayGround(ray, gizmoNow()?.center.y ?? 0);
    if (!ground) return;
    if (d.mode === 'rotate') {
      turn(ground.x - d.center.x, ground.z - d.center.z);
    } else {
      if (Math.hypot(e.clientX - d.downX, e.clientY - d.downY) >= CLICK_SLOP_PX) d.pick = undefined;
      else if (d.pick !== undefined) return; // not moved yet: may still be a click
      const to = dragTarget(d.mode, d.start, d.grab, ground);
      move(to.x, to.z);
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (canvasRef.current?.hasPointerCapture(e.pointerId)) canvasRef.current.releasePointerCapture(e.pointerId);
    const d = drag.current;
    const kept = e.type !== 'pointercancel';
    drag.current = null;
    if (d && kept && d.mode !== 'rotate' && d.pick !== undefined && Math.hypot(e.clientX - d.downX, e.clientY - d.downY) < CLICK_SLOP_PX) {
      latest.current.onSelect(d.pick, 'add' in d && !!d.add, pointer(e).ray);
    } else if (d && !('lastX' in d)) latest.current.onDrop(kept);
    setHover(null);
  };

  // Wheel zoom needs a non-passive listener to stop the page scrolling.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setView((v) => zoomOrbit(v, Math.exp(e.deltaY * 0.0012)));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  return (
    <div className="absolute inset-0">
      <canvas
        ref={canvasRef}
        data-testid="preview-3d"
        className={`w-full h-full block touch-none ${carrying ? 'cursor-crosshair' : hover || hovered !== null ? 'cursor-pointer' : 'cursor-grab'}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => setHovered(null)}
        onContextMenu={(e) => e.preventDefault()}
      />
      {bar && (
        <div ref={barRef} className="absolute left-0 top-0 invisible">
          {bar}
        </div>
      )}
      {failed && (
        <div className="absolute inset-0 flex items-center justify-center text-sm text-rose-300 bg-slate-950/80 p-4 text-center">
          The 3D preview needs WebGL2: {failed}
        </div>
      )}
      {flyThroughPath && flyThroughPath.length >= 2 && (
        <div className="absolute right-2 top-2 flex items-center gap-2 bg-slate-950/90 border border-emerald-400 px-2.5 py-1 text-xs text-emerald-200">
          <span>200 mph Sightline Fly-Through</span>
          {onStopFlyThrough && (
            <button
              type="button"
              onClick={onStopFlyThrough}
              className="px-1.5 py-0.5 border border-emerald-500/70 hover:bg-emerald-500/20 cursor-pointer"
            >
              Stop
            </button>
          )}
        </div>
      )}
      <div className="absolute left-2 right-14 bottom-2 w-fit text-[11px] text-slate-300 bg-slate-950/70 px-2 py-1 pointer-events-none">
        Drag to orbit · right-drag to pan · wheel to zoom · click to select, Shift-click to add
      </div>
    </div>
  );
}

/** Outlines as thin edges round the foot and the top of each thing. */
function edgeItems(s: Scene, outlines: readonly EntityOutline[], cameraDistance: number, color: [number, number, number]): RenderItem[] {
  const items: RenderItem[] = [];
  const t = Math.max(0.2, cameraDistance * 0.003);
  for (const o of outlines) {
    for (const sh of o.shapes) {
      const corners = shapeCorners(sh, 1);
      for (const y of o.height > 0 ? [0.4, o.height] : [0.4]) {
        corners.forEach(([ax, az], i) => {
          const [bx, bz] = corners[(i + 1) % corners.length];
          const len = Math.hypot(bx - ax, bz - az);
          const p = { x: (ax + bx) / 2, y, z: (az + bz) / 2 };
          const m = mat4.create();
          const q = quat.identity();
          quat.fromEulerYXZ(q, Math.atan2(-(bz - az), bx - ax), 0, 0);
          mat4.fromPositionQuatScale(m, p, q, { x: len, y: t, z: t });
          items.push({ mesh: s.box, texture: s.white, worldMatrix: m, tint: [...color, 1], boundingCenter: p, boundingScale: len + t });
        });
      }
    }
  }
  return items;
}

/** Off the ground, so that it shows. */
const SHORTCUT_LIFT_M = 0.25;
const SHORTCUT_TINT: [number, number, number, number] = [0.85, 0.5, 0.15, 1];

/** Each piece of a shortcut's curve as a flat box of its width. */
function shortcutItems(s: Scene, shortcuts: ReadonlyArray<readonly SplinePoint[]>): RenderItem[] {
  return shortcuts.flatMap((curve) =>
    curve.slice(1).map((b, i) => {
      const a = curve[i];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      const widthM = (a.widthM + b.widthM) / 2;
      const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 + SHORTCUT_LIFT_M, z: (a.z + b.z) / 2 };
      const worldMatrix = mat4.create();
      const turn = quat.identity();
      quat.fromEulerYXZ(turn, Math.atan2(-(b.z - a.z), b.x - a.x), 0, 0);
      mat4.fromPositionQuatScale(worldMatrix, middle, turn, { x: len, y: 0.05, z: widthM });
      return { mesh: s.box, texture: s.white, worldMatrix, tint: SHORTCUT_TINT, boundingCenter: middle, boundingScale: len + widthM };
    }),
  );
}

/** The gizmo as boxes: two arrows, a ring of segments, and a centre block. */
function gizmoItems(s: Scene, g: GizmoLayout, active: GizmoPart | null): RenderItem[] {
  const items: RenderItem[] = [];
  const t = g.size * 0.05;
  const tint = (part: GizmoPart): [number, number, number, number] => {
    const [r, gr, b] = COLORS[part];
    const k = active === part ? 1.25 : 0.9;
    return [r * k, gr * k, b * k, 1];
  };
  const push = (p: Point3, sx: number, sy: number, sz: number, yaw: number, part: GizmoPart) => {
    const m = mat4.create();
    const q = quat.identity();
    quat.fromEulerYXZ(q, yaw, 0, 0);
    mat4.fromPositionQuatScale(m, p, q, { x: sx, y: sy, z: sz });
    items.push({ mesh: s.box, texture: s.white, worldMatrix: m, tint: tint(part), boundingCenter: { ...p }, boundingScale: Math.max(sx, sy, sz) * 2 });
  };
  const c = g.center;
  for (const axis of ['x', 'z'] as const) {
    const end = arrowEnd(g, axis);
    const mid = { x: (c.x + end.x) / 2, y: c.y, z: (c.z + end.z) / 2 };
    if (axis === 'x') push(mid, g.size, t, t, 0, 'x');
    else push(mid, t, t, g.size, 0, 'z');
    push(end, t * 3, t * 3, t * 3, 0, axis);
  }
  if (g.canRotate) {
    const pts = ringPoints(g);
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      push({ x: (a.x + b.x) / 2, y: c.y, z: (a.z + b.z) / 2 }, len * 1.05, t * 0.8, t * 0.8, Math.atan2(-(b.z - a.z), b.x - a.x), 'rotate');
    }
  }
  push(c, t * 4, t * 4, t * 4, 0, 'free');
  return items;
}
