import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronDown, ChevronUp, Disc, Megaphone } from 'lucide-react';
import { GameAction, TouchInputAdapter } from '../engine/input';
import { TransmissionMode } from '@metro/sim/engine/physics';

interface TouchControlsProps {
  touchAdapter: TouchInputAdapter | null;
  transmissionMode: TransmissionMode;
}

export function TouchControls({ touchAdapter, transmissionMode }: TouchControlsProps) {
  if (!touchAdapter) return null;

  const bindHold = (action: GameAction) => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.preventDefault();
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      touchAdapter.setActionState(action, 1);
    },
    onPointerUp: (e: React.PointerEvent) => {
      e.preventDefault();
      touchAdapter.setActionState(action, 0);
    },
    onPointerCancel: () => touchAdapter.setActionState(action, 0),
    onLostPointerCapture: () => touchAdapter.setActionState(action, 0),
  });

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-3 z-20 flex items-end justify-between gap-3 px-3 sm:px-6 touch-none select-none">
      {/* Left Hand: Steering Pad */}
      <div className="pointer-events-auto flex shrink-0 items-center gap-2.5">
        <button
          type="button"
          aria-label="Steer Left"
          {...bindHold('steerLeft')}
          className="w-16 h-16 sm:w-18 sm:h-18 flex items-center justify-center bg-slate-950/70 active:bg-amber-500 active:text-slate-950 text-white border border-white/20 backdrop-blur-sm touch-none"
        >
          <ArrowLeft className="w-7 h-7" />
        </button>
        <button
          type="button"
          aria-label="Steer Right"
          {...bindHold('steerRight')}
          className="w-16 h-16 sm:w-18 sm:h-18 flex items-center justify-center bg-slate-950/70 active:bg-amber-500 active:text-slate-950 text-white border border-white/20 backdrop-blur-sm touch-none"
        >
          <ArrowRight className="w-7 h-7" />
        </button>
      </div>

      {/* Right Hand: Manual Shift (when Manual), Drift, Brake, Accelerate */}
      <div className="pointer-events-auto flex flex-col items-end gap-2">
        {transmissionMode === 'manual' && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Shift Down"
              onPointerDown={(e) => {
                e.preventDefault();
                touchAdapter.triggerPress('shiftDown');
              }}
              className="w-12 h-10 flex items-center justify-center bg-slate-950/80 active:bg-amber-500 active:text-slate-950 text-amber-300 border border-white/20 text-xs font-bold touch-none"
            >
              <ChevronDown className="w-4 h-4" />
              <span>G-</span>
            </button>
            <button
              type="button"
              aria-label="Shift Up"
              onPointerDown={(e) => {
                e.preventDefault();
                touchAdapter.triggerPress('shiftUp');
              }}
              className="w-12 h-10 flex items-center justify-center bg-slate-950/80 active:bg-amber-500 active:text-slate-950 text-amber-300 border border-white/20 text-xs font-bold touch-none"
            >
              <ChevronUp className="w-4 h-4" />
              <span>G+</span>
            </button>
          </div>
        )}

        <div className="flex flex-wrap-reverse items-end justify-end gap-2">
          <button
            type="button"
            aria-label="N2O Nitro Boost"
            {...bindHold('nitro')}
            className="w-11 h-11 flex flex-col items-center justify-center bg-sky-950/80 active:bg-sky-400 active:text-slate-950 text-sky-300 border border-sky-400/45 backdrop-blur-sm text-[10px] font-bold touch-none"
          >
            <span>N2O</span>
          </button>
          <button
            type="button"
            aria-label="Horn"
            onPointerDown={(e) => {
              e.preventDefault();
              touchAdapter.triggerPress('horn');
            }}
            className="w-11 h-11 flex flex-col items-center justify-center bg-slate-950/70 active:bg-amber-500 active:text-slate-950 text-amber-300 border border-white/20 backdrop-blur-sm text-[10px] font-semibold touch-none"
          >
            <Megaphone className="w-4 h-4" />
            <span>HORN</span>
          </button>
          <button
            type="button"
            aria-label="Handbrake Drift"
            {...bindHold('handbrake')}
            className="w-13 h-13 flex flex-col items-center justify-center bg-slate-950/70 active:bg-amber-500 active:text-slate-950 text-amber-400 border border-white/20 backdrop-blur-sm text-[10px] font-semibold touch-none"
          >
            <Disc className="w-4 h-4" />
            <span>DRIFT</span>
          </button>
          <button
            type="button"
            aria-label="Brake or Reverse"
            {...bindHold('brake')}
            className="w-14 h-16 flex flex-col items-center justify-center bg-red-950/75 active:bg-red-500 text-white border border-red-400/35 backdrop-blur-sm text-[10px] font-semibold touch-none"
          >
            <ArrowDown className="w-5 h-5" />
            <span>BRK</span>
          </button>
          <button
            type="button"
            aria-label="Accelerate"
            {...bindHold('throttle')}
            className="w-16 h-20 flex flex-col items-center justify-center bg-emerald-950/80 active:bg-emerald-400 active:text-slate-950 text-emerald-200 border border-emerald-400/40 backdrop-blur-sm text-xs font-bold touch-none"
          >
            <ArrowUp className="w-6 h-6" />
            <span>GAS</span>
          </button>
        </div>
      </div>
    </div>
  );
}
