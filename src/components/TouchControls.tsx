import { ArrowBigLeft, ArrowBigRight, ArrowLeft, ArrowRight, ChevronDown, ChevronUp, History, Megaphone } from 'lucide-react';
import { type CSSProperties, type PointerEvent, type ReactNode, useEffect, useState } from 'react';
import { TransmissionMode } from '@metro/sim/engine/physics';
import { GameAction, type TouchGas, TouchInputAdapter } from '../engine/input';
import type { SignalMode } from '../game/carSignals';
import type { HudButton, HudLayout } from '../ui/hud/hudLayout';
import { toStage, useStage } from '../ui/stage';

interface TouchControlsProps {
  layout: HudLayout;
  touchAdapter: TouchInputAdapter | null;
  transmissionMode: TransmissionMode;
  signalMode: SignalMode;
  gas: TouchGas;
  onRewindHeld: (held: boolean) => void;
}

/** Round outlined pedals and steering, each where the HUD's layout puts it. */
export function TouchControls({ layout, touchAdapter, transmissionMode, signalMode, gas, onRewindHeld }: TouchControlsProps) {
  const { buttons, scale } = layout;
  const stage = useStage();
  const [lit, setLit] = useState({ gas: false, nitro: false });
  // With automatic gas N2O has the big button to itself.
  const nitroAt = buttons && (gas === 'auto' ? buttons.gas : buttons.nitro);

  useEffect(() => {
    if (!touchAdapter) return;
    touchAdapter.setGas(gas);
    return () => {
      touchAdapter.setGas('hand');
      touchAdapter.pedals.releaseAll();
    };
  }, [touchAdapter, gas]);
  useEffect(() => {
    if (nitroAt) touchAdapter?.pedals.place(nitroAt);
  }, [touchAdapter, nitroAt]);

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
  /** Gas and N2O: the thumb may slide from one to the other. */
  const pedal = () => {
    const { pedals } = touchAdapter;
    const change = (move: (pointer: number, x: number, y: number) => void) => (e: PointerEvent) => {
      const { x, y } = toStage(stage, e.clientX, e.clientY);
      move(e.pointerId, x, y);
      if (pedals.gas !== lit.gas || pedals.nitro !== lit.nitro) setLit({ gas: pedals.gas, nitro: pedals.nitro });
    };
    const lift = change((pointer) => pedals.up(pointer));
    return {
      onPointerDown: (e: PointerEvent) => {
        e.preventDefault();
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        change((pointer, x, y) => pedals.down(pointer, x, y))(e);
      },
      onPointerMove: change((pointer, x, y) => pedals.move(pointer, x, y)),
      onPointerUp: lift,
      onPointerCancel: lift,
      onLostPointerCapture: lift,
    };
  };
  const press = (a: GameAction) => ({
    onPointerDown: (e: PointerEvent) => {
      e.preventDefault();
      touchAdapter.triggerPress(a);
    },
  });
  const button = (at: HudButton, label: string, handlers: ReturnType<typeof hold> | ReturnType<typeof pedal> | ReturnType<typeof press>, face: ReactNode, fontPx = 14, r = buttons[at], on?: boolean) => {
    const style: CSSProperties = { left: r.x, top: r.y, width: r.w, height: r.h, fontSize: fontPx * scale };
    return (
      <button key={at} type="button" aria-label={label} data-hud={at} data-on={on} {...handlers} className="hud-button hud-text absolute flex touch-none items-center justify-center rounded-full font-semibold" style={style}>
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
      {signalMode === 'manual' && button('signalLeft', 'Signal left', press('signalLeft'), <ArrowBigLeft {...icon(24)} className="hud-accent fill-current" />)}
      {signalMode === 'manual' && button('signalRight', 'Signal right', press('signalRight'), <ArrowBigRight {...icon(24)} className="hud-accent fill-current" />)}
      {gas === 'hand' && button('gas', 'Accelerate', pedal(), 'Gas', 20, buttons.gas, lit.gas)}
      {button('brake', 'Brake or reverse', action('brake'), 'Brake', 17)}
      {button('slide', 'Handbrake', action('handbrake'), 'Slide', 15)}
      {button('nitro', 'N2O boost', pedal(), 'N2O', gas === 'auto' ? 20 : 17, nitroAt ?? buttons.nitro, lit.nitro)}
      {button('horn', 'Horn', press('horn'), <Megaphone {...icon(20)} />)}
      {button('rewind', 'Hold to rewind', hold(onRewindHeld), <History {...icon(22)} />)}
    </div>
  );
}
