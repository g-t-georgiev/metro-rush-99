import { type CSSProperties, type PointerEvent, useEffect, useState } from 'react';
import { TransmissionMode } from '@metro/sim/engine/physics';
import { GameAction, type TouchGas, TouchInputAdapter } from '../engine/input';
import type { SignalMode } from '../game/carSignals';
import type { HudButton, HudLayout } from '../ui/hud/hudLayout';
import { toStage, useStage } from '../ui/stage';
import { BUTTON_FACES, faceOf } from './touchButtonFaces';

interface TouchControlsProps {
  layout: HudLayout;
  /** The buttons' usual places, to tell how much larger each one was made. */
  usual: HudLayout['buttons'];
  /** How solid they are, 0..1. */
  opacity: number;
  touchAdapter: TouchInputAdapter | null;
  transmissionMode: TransmissionMode;
  signalMode: SignalMode;
  gas: TouchGas;
  onRewindHeld: (held: boolean) => void;
}

/** Round outlined pedals and steering, each where the HUD's layout puts it. */
export function TouchControls({ layout, usual, opacity, touchAdapter, transmissionMode, signalMode, gas, onRewindHeld }: TouchControlsProps) {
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

  if (!touchAdapter || !buttons || !usual) return null;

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
  const button = (at: HudButton, handlers: ReturnType<typeof hold> | ReturnType<typeof pedal> | ReturnType<typeof press>, on?: boolean, place: HudButton = at) => {
    const r = buttons[place];
    const { face, fontSize } = faceOf(at, scale * (r.w / usual[place].w));
    // N2O in the place of the gas has the letters of the gas.
    const style: CSSProperties = { left: r.x, top: r.y, width: r.w, height: r.h, fontSize: place === at ? fontSize : fontSize * (BUTTON_FACES[place].fontPx / BUTTON_FACES[at].fontPx) };
    return (
      <button key={at} type="button" aria-label={BUTTON_FACES[at].label} data-hud={at} data-on={on} {...handlers} className="hud-button hud-text absolute flex touch-none items-center justify-center rounded-full font-semibold" style={style}>
        {face}
      </button>
    );
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-20 touch-none select-none" style={{ '--button-opacity': opacity } as CSSProperties}>
      {button('steerLeft', action('steerLeft'))}
      {button('steerRight', action('steerRight'))}
      {transmissionMode === 'manual' && button('shiftDown', press('shiftDown'))}
      {transmissionMode === 'manual' && button('shiftUp', press('shiftUp'))}
      {signalMode === 'manual' && button('signalLeft', press('signalLeft'))}
      {signalMode === 'manual' && button('signalRight', press('signalRight'))}
      {gas === 'hand' && button('gas', pedal(), lit.gas)}
      {button('brake', action('brake'))}
      {button('slide', action('handbrake'))}
      {button('nitro', pedal(), lit.nitro, gas === 'auto' ? 'gas' : 'nitro')}
      {button('horn', press('horn'))}
      {button('rewind', hold(onRewindHeld))}
    </div>
  );
}
