import { Minus, Plus } from 'lucide-react';
import { type PointerEvent, useEffect, useState } from 'react';
import type { TransmissionMode } from '@metro/sim/engine/physics';
import { BUTTON_FACES, faceOf } from '../../components/touchButtonFaces';
import type { TouchGas } from '../../engine/input';
import type { SignalMode } from '../../game/carSignals';
import type { Rect } from '../../game/mirrorLayout';
import { buttonPreference, type Held } from '../../game/services/ButtonPreference';
import { toStage, useStage } from '../stage';
import type { HudButton, HudLayout } from './hudLayout';
import { type ButtonBoard, canResize, dropPlace, moveButton, resizeButton } from './ownButtons';

interface ButtonEditorProps {
  /** The layout as driven with, and with no button moved. */
  layout: HudLayout;
  board: ButtonBoard;
  held: Held;
  gas: TouchGas;
  transmissionMode: TransmissionMode;
  signalMode: SignalMode;
  onDone: () => void;
}

interface Drag {
  button: HudButton;
  pointer: number;
  /** From the button's corner to the finger. */
  dx: number;
  dy: number;
  x: number;
  y: number;
}

const box = (r: Rect) => ({ left: r.x, top: r.y, width: r.w, height: r.h });

/** Over the driving screen, with the world stopped: every touch button can be dragged and made larger or smaller. */
export function ButtonEditor({ layout, board, held, gas, transmissionMode, signalMode, onDone }: ButtonEditorProps) {
  const stage = useStage();
  const [picked, setPicked] = useState<HudButton | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  // Another screen, or the same one turned: whatever was being dragged is let go.
  useEffect(() => setDrag(null), [board.usual]);
  const { buttons, scale } = layout;
  if (!buttons) return null;

  const save = (own: ButtonBoard['own']) => buttonPreference.setOwn(held, own);
  // With automatic gas N2O is drawn where the gas is, so that is what is moved.
  const shown = (Object.keys(BUTTON_FACES) as HudButton[]).filter((b) => gas === 'hand' || b !== 'nitro');
  const unused = (b: HudButton) => (transmissionMode !== 'manual' && (b === 'shiftUp' || b === 'shiftDown')) || (signalMode !== 'manual' && (b === 'signalLeft' || b === 'signalRight'));
  const faceFor = (b: HudButton): HudButton => (b === 'gas' && gas === 'auto' ? 'nitro' : b);
  const landing = drag && dropPlace(board, drag.button, drag.x, drag.y);

  const handlers = (b: HudButton) => ({
    onPointerDown: (e: PointerEvent) => {
      e.preventDefault();
      if (drag) return;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      const at = toStage(stage, e.clientX, e.clientY);
      const r = buttons[b];
      setPicked(b);
      setDrag({ button: b, pointer: e.pointerId, dx: at.x - r.x, dy: at.y - r.y, x: r.x, y: r.y });
    },
    onPointerMove: (e: PointerEvent) => {
      if (drag?.pointer !== e.pointerId) return;
      const at = toStage(stage, e.clientX, e.clientY);
      setDrag({ ...drag, x: at.x - drag.dx, y: at.y - drag.dy });
    },
    onPointerUp: (e: PointerEvent) => {
      if (drag?.pointer !== e.pointerId) return;
      const r = buttons[b];
      // A tap only picks it.
      if (Math.hypot(drag.x - r.x, drag.y - r.y) > 3) save(moveButton(board, b, drag.x, drag.y));
      setDrag(null);
    },
    onPointerCancel: () => setDrag(null),
  });

  const room = layout.tallNotices ?? layout.notices;
  const change = (steps: -1 | 1) => picked && save(resizeButton(board, picked, steps));
  const tool = 'flex min-h-11 min-w-11 items-center justify-center rounded-full border px-3 text-sm font-semibold cursor-pointer disabled:opacity-35 disabled:pointer-events-none';
  const plain = `${tool} border-white/40 bg-slate-950/90 text-white`;
  return (
    <div className="absolute inset-0 z-30 touch-none select-none bg-slate-950/45" data-hud="button-editor">
      <div className="absolute flex flex-col items-center gap-2 overflow-y-auto text-center" style={box(room)}>
        <p className="hud-text text-sm font-semibold" role="status">
          {picked ? BUTTON_FACES[faceFor(picked)].name : 'Drag a button. Tap one to change its size.'}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button type="button" aria-label="Smaller" className={plain} disabled={!picked || !canResize(board, picked, -1)} onClick={() => change(-1)}>
            <Minus className="h-5 w-5" />
          </button>
          <button type="button" aria-label="Larger" className={plain} disabled={!picked || !canResize(board, picked, 1)} onClick={() => change(1)}>
            <Plus className="h-5 w-5" />
          </button>
          <button type="button" className={plain} disabled={Object.keys(board.own).length === 0} onClick={() => save({})}>
            Reset
          </button>
          <button type="button" className={`${tool} border-amber-400 bg-amber-500 text-slate-950`} onClick={onDone}>
            Done
          </button>
        </div>
      </div>
      {landing && <div className="pointer-events-none absolute rounded-full border-2 border-dashed border-amber-400" style={box(landing)} />}
      {shown.map((b) => {
        const r = buttons[b];
        const at = drag?.button === b ? { ...r, x: drag.x, y: drag.y } : r;
        const { face, fontSize } = faceOf(faceFor(b), scale * (r.w / board.usual.buttons![b].w));
        return (
          <button
            key={b}
            type="button"
            aria-label={BUTTON_FACES[faceFor(b)].name}
            aria-pressed={picked === b}
            data-hud={b}
            {...handlers(b)}
            className={`hud-button hud-text absolute flex touch-none items-center justify-center rounded-full font-semibold ${picked === b ? 'outline-3 outline-offset-2 outline-amber-400' : ''}`}
            style={{ ...box(at), fontSize, opacity: unused(b) ? 0.5 : 1 }}
          >
            {face}
          </button>
        );
      })}
    </div>
  );
}
