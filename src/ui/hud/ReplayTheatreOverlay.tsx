import type { ReplayCameraMode } from '@metro/sim/sim/replayDirector';
import { ChevronLeft, ChevronRight, Film, Pause, Play, Rewind, RotateCcw, X } from 'lucide-react';
import { useGameWorld } from '../../hooks';
import { useTelemetry } from '../useTelemetry';

const SPEED_PRESETS = [0.25, 0.5, 1, 2, 4] as const;

const CAMERA_OPTIONS: ReadonlyArray<{ mode: ReplayCameraMode; label: string }> = [
  { mode: 'auto', label: 'Auto' },
  { mode: 'trackside', label: 'Trackside' },
  { mode: 'drift', label: 'Drift' },
  { mode: 'helicopter', label: 'Heli' },
  { mode: 'bumper', label: 'Bumper' },
  { mode: 'chase', label: 'Chase' },
];

function formatTimecode(sec: number): string {
  const clamped = Math.max(0, sec);
  const mins = Math.floor(clamped / 60);
  const rem = clamped - mins * 60;
  const whole = Math.floor(rem);
  const tenths = Math.floor((rem - whole) * 10);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${tenths}`;
}

/**
 * Full-screen Replay Theatre HUD: broadcast camera director slate, timeline
 * scrubber, forward/reverse transport speeds, focus-car switcher, and camera modes.
 */
export function ReplayTheatreOverlay() {
  const world = useGameWorld();
  const t = useTelemetry((s) => ({
    replayPlaying: s.replayPlaying,
    replayTimeSec: s.replayTimeSec,
    replayDurationSec: s.replayDurationSec,
    replaySpeed: s.replaySpeed,
    replayCameraMode: s.replayCameraMode,
    replayDirectorCaption: s.replayDirectorCaption,
    replayFocusSlot: s.replayFocusSlot,
    replayFocusName: s.replayFocusName,
    replayCarCount: s.replayCarCount,
    replayEventCount: s.replayEventCount,
    replayMemoryKb: s.replayMemoryKb,
    replayCars: s.replayCars,
  }));

  const maxSec = Math.max(0.1, t.replayDurationSec);
  const curSec = Math.min(t.replayTimeSec, maxSec);

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-3 stage-sm:p-5">
      {/* Top Broadcast Slate */}
      <div className="flex items-start justify-between gap-3">
        <div className="pointer-events-auto bg-slate-950/85 backdrop-blur-sm border border-white/15 px-3.5 py-2 shadow-[0_8px_24px_rgba(0,0,0,0.55)]">
          <div className="flex items-center gap-2 text-xs text-slate-300">
            <Film className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="font-display text-sm font-semibold text-white whitespace-nowrap">Replay Theatre</span>
            <span className="text-slate-500" aria-hidden="true">·</span>
            <span className="text-cyan-300 font-medium whitespace-nowrap">{t.replayDirectorCaption}</span>
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[11px] font-mono-tabular text-slate-400">
            <span className="text-slate-200 font-semibold">{t.replayFocusName}</span>
            <span aria-hidden="true">·</span>
            <span>{t.replayCarCount} cars</span>
            <span aria-hidden="true">·</span>
            <span>{t.replayEventCount} events</span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => world?.exitReplayTheatre()}
          className="pointer-events-auto flex items-center gap-1.5 bg-slate-950/85 backdrop-blur-sm border border-white/15 hover:border-amber-400 px-3 py-2 text-xs font-medium text-slate-100 hover:text-amber-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          title="Return to Driving (Esc)"
        >
          <X className="w-3.5 h-3.5" />
          <span>Exit Replay</span>
        </button>
      </div>

      {/* Bottom Transport & Camera Controls */}
      <div className="pointer-events-auto mx-auto w-full max-w-4xl bg-slate-950/90 backdrop-blur-sm border border-white/15 px-4 py-3 shadow-[0_12px_32px_rgba(0,0,0,0.7)] space-y-2.5">
        {/* Timeline Scrubber */}
        <div className="flex items-center gap-3">
          <span className="font-mono-tabular text-xs font-semibold text-white whitespace-nowrap shrink-0">
            {formatTimecode(curSec)}
          </span>
          <input
            type="range"
            min={0}
            max={maxSec}
            step={0.05}
            value={curSec}
            onChange={(e) => world?.seekReplay(Number(e.target.value))}
            aria-label="Replay timeline"
            className="w-full accent-amber-400 cursor-pointer"
          />
          <span className="font-mono-tabular text-xs text-slate-400 whitespace-nowrap shrink-0">
            {formatTimecode(maxSec)}
          </span>
        </div>

        {/* Transport, Focus Switcher, and Camera Modes */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          {/* Play / Speed Controls */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => world?.seekReplay(0)}
              className="flex items-center justify-center w-8 h-8 bg-slate-900 border border-white/10 text-slate-200 hover:border-amber-400 hover:text-amber-300 transition-colors cursor-pointer"
              title="Jump to Start"
              aria-label="Jump to start"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => world?.setReplaySpeed(-2)}
              className={`flex items-center gap-1 px-2.5 h-8 border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                t.replaySpeed < 0
                  ? 'bg-cyan-500 border-cyan-400 text-slate-950 font-semibold'
                  : 'bg-slate-900 border-white/10 text-slate-200 hover:border-cyan-400'
              }`}
              title="Play in Reverse (-2x)"
            >
              <Rewind className="w-3.5 h-3.5" />
              <span className="font-mono-tabular">-2x</span>
            </button>

            <button
              type="button"
              onClick={() => world?.toggleReplayPlayPause()}
              className="flex items-center gap-1.5 px-3 h-8 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              aria-label={t.replayPlaying ? 'Pause replay' : 'Play replay'}
            >
              {t.replayPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{t.replayPlaying ? 'Pause' : 'Play'}</span>
            </button>

            <div className="flex items-center gap-0.5 ml-1">
              {SPEED_PRESETS.map((spd) => (
                <button
                  key={spd}
                  type="button"
                  onClick={() => world?.setReplaySpeed(spd)}
                  className={`px-2 h-8 border font-mono-tabular transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    Math.abs(t.replaySpeed - spd) < 0.01
                      ? 'bg-amber-500/25 border-amber-400 text-amber-300 font-semibold'
                      : 'bg-slate-900 border-white/10 text-slate-300 hover:text-white'
                  }`}
                >
                  {spd}x
                </button>
              ))}
            </div>
          </div>

          {/* Car Focus Switcher */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => world?.cycleReplayFocus(-1)}
              className="flex items-center justify-center w-8 h-8 bg-slate-900 border border-white/10 text-slate-200 hover:border-amber-400 cursor-pointer"
              title="Previous Vehicle"
              aria-label="Previous vehicle"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <select
              value={t.replayFocusSlot}
              onChange={(e) => world?.setReplayFocusSlot(Number(e.target.value))}
              aria-label="Focused vehicle"
              className="h-8 bg-slate-900 border border-white/15 px-2 text-xs text-slate-100 max-w-[160px] truncate focus:outline-none focus:border-amber-400 cursor-pointer"
            >
              {t.replayCars.map((car) => (
                <option key={car.slot} value={car.slot}>
                  {car.slot === 0 ? `${car.name} (You)` : `${car.name} · ${car.role}`}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => world?.cycleReplayFocus(1)}
              className="flex items-center justify-center w-8 h-8 bg-slate-900 border border-white/10 text-slate-200 hover:border-amber-400 cursor-pointer"
              title="Next Vehicle"
              aria-label="Next vehicle"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Camera Mode Segmented Controls */}
          <div className="flex flex-wrap items-center gap-1">
            {CAMERA_OPTIONS.map(({ mode, label }) => (
              <button
                key={mode}
                type="button"
                onClick={() => world?.setReplayCameraMode(mode)}
                className={`px-2.5 h-8 border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  t.replayCameraMode === mode
                    ? 'bg-cyan-500 border-cyan-400 text-slate-950 font-semibold'
                    : 'bg-slate-900 border-white/10 text-slate-300 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between text-[11px] font-mono-tabular text-slate-400 pt-0.5 border-t border-white/10">
          <span>Bit-packed buffer · {t.replayMemoryKb} KB</span>
          <span>Speed {t.replaySpeed}x</span>
        </div>
      </div>
    </div>
  );
}
