import { ReactNode, useEffect, useRef, useState } from 'react';
import { drawPlan, PlanScene } from './planDraw';
import { fitView, panBy, PlanView, resizeView, screenToWorld, zoomAt } from './viewport';

/** Wheel notches per doubling of the zoom. */
const WHEEL_PX_PER_DOUBLING = 600;

/** A press that moves less than this is a click. */
export const CLICK_SLOP_PX = 4;

/** The active tool's pointer handlers, in world metres. `down` returns true to take the drag (no pan). */
export interface PlanTool {
  down: (world: { x: number; z: number }, button: number, pxPerM: number, shift: boolean) => boolean;
  /** A click on what `down` left alone. */
  tap?: (world: { x: number; z: number }, pxPerM: number) => void;
  /** The pointer moves with nothing pressed. */
  hover?: (world: { x: number; z: number }) => void;
  /** The drag was taken away (a touch turned into a gesture): put things back. */
  cancel?: () => void;
  move?: (world: { x: number; z: number }, pxPerM: number) => void;
  up?: (world: { x: number; z: number }, pxPerM: number) => void;
  /** Drawn over the plan, in screen pixels. */
  overlay?: (ctx: CanvasRenderingContext2D, view: PlanView) => void;
  cursor?: string;
}

export interface PlanCanvasProps {
  scene: PlanScene | null;
  tool?: PlanTool | null;
  /** Bumped to refit the view to the level. */
  fitKey: number;
  onCursor: (world: { x: number; z: number } | null, pxPerM: number) => void;
  onFile: (file: File) => void;
  /** Drawn over the plan as page elements, for a view (the buttons by the selection). */
  over?: (view: PlanView) => ReactNode;
}

/** Sizes a canvas to the view at the screen's own resolution, which it returns. */
function fitCanvas(canvas: HTMLCanvasElement, view: PlanView): number {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(view.width * dpr));
  const h = Math.max(1, Math.round(view.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return dpr;
}

/** The 2D plan: drag to pan, wheel or pinch to zoom around the pointer, drop a JSON file to open it. */
export function PlanCanvas({ scene, tool, fitKey, onCursor, onFile, over }: PlanCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  /** The city, drawn again only when it or the view changes; the tool's marks are on the canvas over it. */
  const baseRef = useRef<HTMLCanvasElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  /** Where the press that may still be a click went down. */
  const tap = useRef<{ x: number; y: number } | null>(null);
  const [view, setView] = useState<PlanView | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const drag = useRef<{ x: number; y: number; id: number } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<number | null>(null);
  const toolDrag = useRef<number | null>(null);

  const halfExtent = scene?.bake.halfExtent ?? 0;

  // Track the canvas size; refit when the level (or fitKey) changes.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const fit = () => {
      const { width, height } = wrap.getBoundingClientRect();
      const h = halfExtent || 100;
      setView(fitView(width, height, { minX: -h, maxX: h, minZ: -h, maxZ: h }));
    };
    fit();
    const ro = new ResizeObserver(() => {
      const { width, height } = wrap.getBoundingClientRect();
      setView((v) => (v ? resizeView(v, width, height) : v));
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [fitKey, halfExtent]);

  useEffect(() => {
    const canvas = baseRef.current;
    if (!canvas || !view) return;
    const dpr = fitCanvas(canvas, view);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (scene) drawPlan(ctx, view, scene, dpr);
    else {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#0b0f16';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  }, [view, scene]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !view) return;
    const dpr = fitCanvas(canvas, view);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!scene || !tool?.overlay) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.save();
    tool.overlay(ctx, view);
    ctx.restore();
  }, [view, scene, tool]);

  // Wheel needs a non-passive listener to stop the page from scrolling.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
      setView((v) => (v ? zoomAt(v, e.clientX - r.left, e.clientY - r.top, Math.pow(2, -dy / WHEEL_PX_PER_DOUBLING)) : v));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  return (
    <div
      ref={wrapRef}
      className="relative w-full h-full overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files[0];
        if (file) onFile(file);
      }}
    >
      <canvas ref={baseRef} className="absolute inset-0 w-full h-full" aria-hidden />
      <canvas
        ref={canvasRef}
        data-testid="plan-canvas"
        className={`absolute inset-0 w-full h-full touch-none ${tool?.cursor ?? 'cursor-grab active:cursor-grabbing'}`}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          canvasRef.current!.setPointerCapture(e.pointerId);
          const p = local(e);
          pointers.current.set(e.pointerId, p);
          if (tool && view && pointers.current.size === 1 && e.button !== 1 && tool.down(screenToWorld(view, p.x, p.y), e.button, view.pxPerM, e.shiftKey)) {
            tap.current = null;
            toolDrag.current = e.pointerId;
            return;
          }
          tap.current = pointers.current.size === 1 && e.button === 0 ? p : null;
          if (toolDrag.current !== null) return;
          drag.current = { ...p, id: e.pointerId };
          pinch.current = null;
        }}
        onPointerMove={(e) => {
          const p = local(e);
          if (view) onCursor(screenToWorld(view, p.x, p.y), view.pxPerM);
          if (!pointers.current.has(e.pointerId)) {
            if (view) tool?.hover?.(screenToWorld(view, p.x, p.y));
            return;
          }
          if (tap.current && Math.hypot(p.x - tap.current.x, p.y - tap.current.y) >= CLICK_SLOP_PX) tap.current = null;
          pointers.current.set(e.pointerId, p);
          if (toolDrag.current === e.pointerId) {
            if (view) tool?.move?.(screenToWorld(view, p.x, p.y), view.pxPerM);
            return;
          }
          if (pointers.current.size === 2) {
            const [a, b] = [...pointers.current.values()];
            const dist = Math.hypot(a.x - b.x, a.y - b.y);
            const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
            if (pinch.current) setView((v) => (v ? zoomAt(v, mid.x, mid.y, dist / pinch.current!) : v));
            pinch.current = dist;
            return;
          }
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          setView((v) => (v ? panBy(v, p.x - d.x, p.y - d.y) : v));
          drag.current = { ...p, id: e.pointerId };
        }}
        onPointerUp={(e) => {
          pointers.current.delete(e.pointerId);
          if (toolDrag.current === e.pointerId) {
            toolDrag.current = null;
            const p = local(e);
            if (view) tool?.up?.(screenToWorld(view, p.x, p.y), view.pxPerM);
            return;
          }
          pinch.current = null;
          if (drag.current?.id === e.pointerId) drag.current = null;
          const at = tap.current;
          tap.current = null;
          if (at && view) tool?.tap?.(screenToWorld(view, at.x, at.y), view.pxPerM);
        }}
        onPointerCancel={(e) => {
          pointers.current.delete(e.pointerId);
          if (toolDrag.current !== null) tool?.cancel?.();
          toolDrag.current = null;
          tap.current = null;
          pinch.current = null;
          drag.current = null;
        }}
        onPointerLeave={() => view && onCursor(null, view.pxPerM)}
      />
      {view && over?.(view)}
      {dragOver && (
        <div className="absolute inset-3 border-2 border-dashed border-amber-400 bg-amber-500/10 flex items-center justify-center text-amber-300 font-semibold pointer-events-none">
          Drop a level JSON file to open it
        </div>
      )}
    </div>
  );
}
