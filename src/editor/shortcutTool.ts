import type { SplinePoint } from '@metro/sim/engine/spline';
import type { CityBake } from '@metro/sim/game/cityBake';
import type { EditResult, LevelDoc } from './levelEdits';
import { pointHandles } from './pathEdits';
import type { PlanTool } from './PlanCanvas';
import { DOUBLE_CLICK_MS, drawHandles, HANDLE_PX, handleAt } from './planHandles';
import { curveOf, insertShortcutPoint, moveShortcutPoint, removeShortcutPoint, shortcutAt, shortcutList } from './shortcutEdits';
import { type PlanView, worldToScreen } from './viewport';

type Spot = { x: number; z: number };

/** What the tool needs of the editor. */
export interface ShortcutDesk {
  doc: LevelDoc;
  /** The level as it is while something is dragged. */
  live: LevelDoc;
  bake: CityBake | null;
  selected: number | null;
  select: (index: number | null) => void;
  /** The points of a new one so far. */
  draft: Array<[number, number]> | null;
  setDraft: (points: Array<[number, number]>) => void;
  finishDraft: () => void;
  /** The last click of the draft and the point being dragged, kept from one picture to the next. */
  held: { click: (Spot & { t: number }) | null; drag: { base: LevelDoc; index: number; k: number } | null };
  commit: (r: EditResult) => void;
  preview: (r: EditResult) => void;
  drop: () => void;
  letGo: () => void;
  cursor: Spot | null;
}

const COLOR = { chosen: '#f59e0b', joined: '#4ade80', loose: '#f43f5e', hover: 'rgba(226,232,240,0.7)' };

/** The curve at its real width, with its middle line. */
function strokeCurve(ctx: CanvasRenderingContext2D, view: PlanView, curve: readonly SplinePoint[], color: string, alpha = 0.35): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  const line = (from: number, to: number): void => {
    ctx.beginPath();
    for (let i = from; i <= to; i++) {
      const c = worldToScreen(view, curve[i].x, curve[i].z);
      if (i === from) ctx.moveTo(c.x, c.y);
      else ctx.lineTo(c.x, c.y);
    }
    ctx.stroke();
  };
  ctx.globalAlpha = alpha;
  for (let i = 1; i < curve.length; i++) {
    ctx.lineWidth = Math.max(3, ((curve[i - 1].widthM + curve[i].widthM) / 2) * view.pxPerM);
    line(i - 1, i);
  }
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1.5;
  line(0, curve.length - 1);
  ctx.restore();
}

/** Draws new shortcuts point by point, and drags the points of the one chosen; the curve follows at once. */
export function shortcutTool(d: ShortcutDesk): PlanTool {
  const { doc, bake, held } = d;
  const chosen = d.selected !== null ? shortcutList(d.live)[d.selected] : undefined;
  const handles = chosen ? pointHandles(chosen.points.map((p): [number, number] => [p.x, p.z]), false) : null;
  const landing = (w: Spot): [number, number] => [Math.round(w.x), Math.round(w.z)];

  const addToDraft = (draft: Array<[number, number]>, w: Spot, pxPerM: number): void => {
    const last = held.click;
    const now = performance.now();
    // A second click on the same spot finishes, as a double click does.
    if (last && now - last.t < DOUBLE_CLICK_MS && Math.hypot(last.x - w.x, last.z - w.z) * pxPerM < HANDLE_PX) return d.finishDraft();
    held.click = { t: now, ...w };
    const [x, z] = landing(w);
    const before = draft[draft.length - 1];
    if (before[0] !== x || before[1] !== z) d.setDraft([...draft, [x, z]]);
  };

  const takeHandle = (index: number, hit: { k: number; mid: boolean }, w: Spot, button: number): void => {
    if (hit.mid && button === 0) {
      const r = insertShortcutPoint(doc, index, hit.k, w.x, w.z);
      d.preview(r);
      if (r.ok) held.drag = { base: r.doc, index, k: hit.k + 1 };
    } else if (!hit.mid && button === 2) d.commit(removeShortcutPoint(doc, index, hit.k));
    else if (!hit.mid && button === 0) held.drag = { base: doc, index, k: hit.k };
  };

  return {
    cursor: 'cursor-crosshair',
    down: (w, button, pxPerM) => {
      if (d.draft) {
        if (button === 2) d.finishDraft();
        else if (button === 0) addToDraft(d.draft, w, pxPerM);
        return button === 0 || button === 2;
      }
      const hit = handles && handleAt(handles, w, pxPerM);
      if (hit && d.selected !== null) {
        takeHandle(d.selected, hit, w, button);
        return true;
      }
      if (button !== 0) return false;
      const at = shortcutAt(doc, bake, w.x, w.z);
      d.select(at);
      if (at === null) {
        d.setDraft([landing(w)]);
        held.click = { t: performance.now(), ...w };
      }
      return true;
    },
    move: (w) => {
      if (held.drag) d.preview(moveShortcutPoint(held.drag.base, held.drag.index, held.drag.k, w.x, w.z));
    },
    up: () => {
      held.drag = null;
      d.drop();
    },
    cancel: d.letGo,
    overlay: (ctx, view) => {
      if (!d.draft && !chosen && d.cursor) {
        const hover = shortcutAt(doc, bake, d.cursor.x, d.cursor.z);
        if (hover !== null) strokeCurve(ctx, view, curveOf(bake, shortcutList(doc)[hover]).curve, COLOR.hover);
      }
      if (chosen && handles) {
        const { curve, joined } = curveOf(bake, chosen);
        strokeCurve(ctx, view, curve, joined ? COLOR.chosen : COLOR.loose);
        drawHandles(ctx, view, handles, chosen.points.map((p) => p.y ?? 0));
      }
      if (!d.draft) return;
      const points = [...d.draft, ...(d.cursor ? [landing(d.cursor)] : [])].filter(([x, z], i, all) => i === 0 || x !== all[i - 1][0] || z !== all[i - 1][1]);
      if (points.length > 1) {
        const { curve, joined } = curveOf(bake, { points: points.map(([x, z]) => ({ x, z })) });
        strokeCurve(ctx, view, curve, joined ? COLOR.joined : COLOR.loose, 0.25);
      }
      drawHandles(ctx, view, { corners: d.draft, mids: [] });
    },
  };
}
