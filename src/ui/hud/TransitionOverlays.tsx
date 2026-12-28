import { Navigation, Rewind } from 'lucide-react';
import { useTelemetry } from '../useTelemetry';

/** Full-screen changes: the fade to black of a fast travel with its progress, and washed-out colours while time runs back. */
export function TransitionOverlays() {
  const t = useTelemetry((s) => ({
    rewinding: s.rewinding,
    fastTravelActive: s.fastTravelActive,
    fastTravelFade: s.fastTravelFade,
    fastTravelLabel: s.fastTravelLabel,
    fastTravelProgress: s.fastTravelProgress,
  }));

  return (
    <>
      {t.rewinding && <div className="pointer-events-none fixed inset-0 bg-slate-950/20 backdrop-saturate-50" />}

      {(t.fastTravelActive || t.fastTravelFade > 0.01) && (
        <div
          className="pointer-events-none fixed inset-0 z-30 bg-slate-950 flex flex-col items-center justify-center transition-opacity duration-75"
          style={{ opacity: t.fastTravelFade }}
        >
          {t.fastTravelFade > 0.35 && (
            <div className="w-72 border border-white/15 bg-slate-900/90 px-4 py-3 text-center space-y-2">
              <div className="flex items-center justify-center gap-2 text-xs font-semibold text-white">
                <Navigation className="w-3.5 h-3.5 text-cyan-400" />
                <span>Fast Travel · {t.fastTravelLabel ?? 'Relocating'}</span>
              </div>
              <div className="h-1.5 bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-cyan-400 transition-all duration-100"
                  style={{ width: `${Math.round(Math.max(0.15, t.fastTravelProgress) * 100)}%` }}
                />
              </div>
              <div className="text-[11px] font-mono-tabular text-slate-400">
                Priming road collision &amp; base geometry
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** What is going on, in words, among the other notices. */
export function TransitionNotice() {
  const back = useTelemetry((s) => (s.rewinding ? { cursor: s.rewindCursorSec, available: s.rewindAvailableSec } : null));
  const text = useTelemetry((s) => (!s.rewinding && s.carSwapping && !s.fastTravelActive ? `Swapping to ${s.vehicleName}` : null));
  if (back) {
    return (
      <div role="status" data-hud="rewinding" className="hud-text flex flex-col items-center leading-tight">
        <div className="flex items-center gap-[0.25em] text-[2.25em] font-bold">
          <Rewind aria-hidden className="h-[1em] w-[1em] fill-current" />
          Rewinding
        </div>
        <div className="text-[1.25em] font-bold">
          {back.cursor.toFixed(1)} of {back.available.toFixed(1)} s
        </div>
      </div>
    );
  }
  return text ? <div className="hud-text text-[1.25em] font-bold">{text}</div> : null;
}
