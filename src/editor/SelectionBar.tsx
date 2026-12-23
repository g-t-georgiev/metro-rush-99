import type { EntityOutline, EntityShape } from './entityPick';

export interface SelectionBarProps {
  /** What is selected, by name. */
  name: string;
  canTurn: boolean;
  onMove: () => void;
  /** Turns it 15°: 1 to the left, -1 to the right. */
  onTurn: (way: 1 | -1) => void;
  onCopy: () => void;
  onDelete: () => void;
  /** Shown for a checkpoint: how wide its race gate is, and a way back to what the road gives. */
  gate?: { widthM: number; set: boolean; onReset: () => void };
}

const base = 'px-2.5 py-1.5 text-sm cursor-pointer whitespace-nowrap';
const button = `${base} text-slate-100 hover:bg-amber-500 hover:text-slate-950 disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-slate-100`;

/** The buttons that stand by the selection, on the plan and in 3D. */
export function SelectionBar({ name, canTurn, onMove, onTurn, onCopy, onDelete, gate }: SelectionBarProps) {
  const noTurn = canTurn ? undefined : 'This has no facing to turn';
  return (
    <div role="toolbar" aria-label="Selection" data-testid="selection-bar" className="w-max bg-slate-950/95 border border-amber-500 shadow-lg shadow-black/50">
      <div className="flex items-center gap-2 px-2.5 pt-1 text-xs max-w-80">
        <span className="text-amber-300 truncate">{name}</span>
        {gate && <span className="ml-auto whitespace-nowrap text-pink-300">gate {Math.round(gate.widthM)} m</span>}
        {gate?.set && (
          <button type="button" onClick={gate.onReset} title="Let the road set the gate's direction and width again" className="whitespace-nowrap underline text-slate-300 hover:text-amber-300 cursor-pointer">
            Fit to road
          </button>
        )}
      </div>
      <div className="flex">
        <button type="button" className={button} onClick={onMove} title="Pick it up, then click where it should go (M)">
          Move
        </button>
        <button type="button" className={button} onClick={() => onTurn(1)} disabled={!canTurn} title={noTurn ?? 'Turn 15° to the left (Q)'} aria-label="Turn left">
          ↺ Turn
        </button>
        <button type="button" className={button} onClick={() => onTurn(-1)} disabled={!canTurn} title={noTurn ?? 'Turn 15° to the right (E)'} aria-label="Turn right">
          Turn ↻
        </button>
        <button type="button" className={button} onClick={onCopy} title="Make a copy, then click where it should go (Ctrl+D)">
          Copy
        </button>
        <button type="button" className={`${base} text-rose-300 hover:bg-rose-600 hover:text-white`} onClick={onDelete} title="Delete it (Del)">
          Delete
        </button>
      </div>
    </div>
  );
}

/** The corners of a shape on the ground; a circle's are those of the square round it. */
export function shapeCorners(sh: EntityShape, leastM = 0): Array<readonly [number, number]> {
  if (sh.type === 'polygon') return [...sh.points];
  const w = Math.max(leastM, sh.type === 'circle' ? sh.r : sh.w / 2);
  const d = Math.max(leastM, sh.type === 'circle' ? sh.r : sh.d / 2);
  const yaw = sh.type === 'circle' ? 0 : sh.yawRad;
  const c = Math.cos(yaw);
  const n = Math.sin(yaw);
  return ([[-w, -d], [w, -d], [w, d], [-w, d]] as const).map(([x, z]) => [sh.x + x * c + z * n, sh.z - x * n + z * c] as const);
}

/** The box round the outlines, in metres. */
export function outlineBounds(outlines: readonly EntityOutline[]): { x0: number; z0: number; x1: number; z1: number } | null {
  const b = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
  for (const o of outlines) {
    for (const s of o.shapes) {
      for (const [x, z] of shapeCorners(s)) {
        b.x0 = Math.min(b.x0, x);
        b.x1 = Math.max(b.x1, x);
        b.z0 = Math.min(b.z0, z);
        b.z1 = Math.max(b.z1, z);
      }
    }
  }
  return b.x0 <= b.x1 ? b : null;
}

/** Room the bar needs, and the row of tools over the plan it keeps clear of, in pixels. */
export const BAR_W = 304;
export const BAR_H = 56;
const EDGE = 8;
const TOP = 56;

/**
 * Where the bar goes for a selection taking up `box` on screen: under it, or
 * over it (`above`, or without room below), always whole and in view. Null
 * once the selection itself is out of view.
 */
export function placeBar(box: { x0: number; y0: number; x1: number; y1: number }, w: number, h: number, above: boolean): { x: number; y: number } | null {
  if (box.x1 < 0 || box.y1 < 0 || box.x0 > w || box.y0 > h) return null;
  const gap = 16;
  const under = box.y1 + gap;
  const over = box.y0 - gap - BAR_H;
  let y = above ? over : under;
  if (y < TOP) y = under;
  if (y + BAR_H > h - EDGE) y = over;
  return {
    x: Math.max(EDGE, Math.min(w - BAR_W - EDGE, (box.x0 + box.x1 - BAR_W) / 2)),
    y: Math.max(TOP, Math.min(h - BAR_H - EDGE, y)),
  };
}
