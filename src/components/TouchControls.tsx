import { ArrowLeft, ArrowRight, ChevronDown, ChevronUp, History, Megaphone } from 'lucide-react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import { TransmissionMode } from '@metro/sim/engine/physics';
import { GameAction, TouchInputAdapter } from '../engine/input';
import type { HudButton, HudLayout } from '../ui/hud/hudLayout';

interface TouchControlsProps {
  layout: HudLayout;
  touchAdapter: TouchInputAdapter | null;
  transmissionMode: TransmissionMode;
  onRewindHeld: (held: boolean) => void;
}

/** Round outlined pedals and steering, each where the HUD's layout puts it. */
export function TouchControls({ layout, touchAdapter, transmissionMode, onRewindHeld }: TouchControlsProps) {
  const { buttons, scale } = layout;
  if (!touchAdapter || !buttons) return null;

  const hold = (set: (held: boolean) => void) => ({
    onPointerDown: (e: PointerEvent) => {
      e.preventDefault();
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      set(true);
    },
    onPointerUp: (e: PointerEvent) => {
      e.preventDefault();
      set(false);
    },
    onPointerCancel: () => set(false),
    onLostPointerCapture: () => set(false),
  });
  const action = (a: GameAction) => hold((held) => touchAdapter.setActionState(a, held ? 1 : 0));
  const press = (a: GameAction) => ({
    onPointerDown: (e: PointerEvent) => {
      e.preventDefault();
      touchAdapter.triggerPress(a);
    },
  });
  const button = (at: HudButton, label: string, handlers: ReturnType<typeof hold> | ReturnType<typeof press>, face: ReactNode, fontPx = 14) => {
    const r = buttons[at];
    const style: CSSProperties = { left: r.x, top: r.y, width: r.w, height: r.h, fontSize: fontPx * scale };
    return (
      <button key={at} type="button" aria-label={label} data-hud={at} {...handlers} className="hud-button hud-text absolute flex touch-none items-center justify-center rounded-full font-semibold" style={style}>
        {face}
      </button>
    );
  };
  const icon = (px: number) => ({ width: px * scale, height: px * scale, strokeWidth: 2.5 });

  return (
    <div className="pointer-events-none absolute inset-0 z-20 touch-none select-none">
      {button('steerLeft', 'Steer left', action('steerLeft'), <ArrowLeft {...icon(32)} />)}
      {button('steerRight', 'Steer right', action('steerRight'), <ArrowRight {...icon(32)} />)}
      {transmissionMode === 'manual' && button('shiftDown', 'Shift down', press('shiftDown'), <ChevronDown {...icon(24)} />)}
      {transmissionMode === 'manual' && button('shiftUp', 'Shift up', press('shiftUp'), <ChevronUp {...icon(24)} />)}
      {button('gas', 'Accelerate', action('throttle'), 'Gas', 20)}
      {button('brake', 'Brake or reverse', action('brake'), 'Brake', 17)}
      {button('slide', 'Handbrake', action('handbrake'), 'Slide', 15)}
      {button('nitro', 'N2O boost', action('nitro'), 'N2O', 15)}
      {button('horn', 'Horn', press('horn'), <Megaphone {...icon(20)} />)}
      {button('rewind', 'Hold to rewind', hold(onRewindHeld), <History {...icon(22)} />)}
    </div>
  );
}
