import { History, Navigation } from 'lucide-react';
import { useTelemetry } from '../useTelemetry';

/**
 * Renders Phase 4 runtime visual transitions without causing App-level re-renders:
 * - Fast Travel fade-to-black curtain + destination readiness progress
 * - Time Rewind scrub HUD bar & subtle tape-scrub border vignette
 * - Brief vehicle swap staging notice
 */
export function TransitionOverlays() {
  const t = useTelemetry((s) => ({
    rewinding: s.rewinding,
    rewindAvailableSec: s.rewindAvailableSec,
    rewindCursorSec: s.rewindCursorSec,
    fastTravelActive: s.fastTravelActive,
    fastTravelFade: s.fastTravelFade,
    fastTravelLabel: s.fastTravelLabel,
    fastTravelProgress: s.fastTravelProgress,
    carSwapping: s.carSwapping,
    vehicleName: s.vehicleName,
  }));

  return (
    <>
      {t.rewinding && (
        <div className="pointer-events-none fixed inset-0 z-20 border-4 border-cyan-400/55 bg-slate-950/20 backdrop-saturate-50 flex flex-col items-center pt-16 sm:pt-20">
          <div className="flex items-center gap-3 bg-slate-950/90 border border-cyan-400/60 px-4 py-2 text-xs font-mono-tabular text-cyan-200 shadow-lg">
            <History className="w-4 h-4 text-cyan-400 animate-spin" style={{ animationDirection: 'reverse' }} />
            <span className="font-bold tracking-wider text-white">REWINDING</span>
            <span className="text-slate-400">·</span>
            <span>-{t.rewindCursorSec.toFixed(1)}s</span>
            <span className="text-slate-400">/</span>
            <span className="text-slate-400">{t.rewindAvailableSec.toFixed(1)}s buffered</span>
          </div>
        </div>
      )}

      {t.carSwapping && !t.fastTravelActive && (
        <div className="pointer-events-none fixed top-16 left-1/2 -translate-x-1/2 z-20 bg-slate-950/85 border border-amber-400/60 px-3.5 py-1.5 text-xs font-mono-tabular text-amber-200 shadow">
          Swapping to {t.vehicleName}
        </div>
      )}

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
