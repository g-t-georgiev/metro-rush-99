import type { ReplayCameraMode } from '@metro/sim/sim/replayDirector';
import { levelVersion } from '@metro/content';
import { getLevel } from '@metro/sim/game/content/levels';
import { Bookmark, BookmarkCheck, ChevronLeft, ChevronRight, Pause, Play, Rewind, Share2, SkipBack, X } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { replayShelf } from '../../game/replays/ReplayShelf';
import { shareReplay } from '../../game/replays/shareReplay';
import { useGameWorld } from '../../hooks';
import { KEEP_WORDS, SHARE_WORDS } from '../replayWords';
import { useStage } from '../stage';
import { useTelemetry } from '../useTelemetry';

const SPEEDS = [0.25, 0.5, 1, 2, 4] as const;
const BACKWARD = -2;
const CAMERAS: ReadonlyArray<{ mode: ReplayCameraMode; label: string }> = [
  { mode: 'auto', label: 'Auto' },
  { mode: 'trackside', label: 'Trackside' },
  { mode: 'drift', label: 'Close' },
  { mode: 'helicopter', label: 'From above' },
  { mode: 'bumper', label: 'Bumper' },
  { mode: 'chase', label: 'Chase' },
];
/** Room round the controls beside the screen's safe area, px. */
const EDGE_PX = 14;

/** `2:05.3`. */
export function replayClock(sec: number): string {
  const tenths = Math.floor(Math.max(0, sec) * 10 + 1e-6);
  const s = Math.floor(tenths / 10);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${tenths % 10}`;
}

/** The entry `by` places on from the one `is` holds for, round and round. */
export function stepThrough<T>(list: readonly T[], is: (item: T) => boolean, by: 1 | -1): T {
  const at = list.findIndex(is);
  return at < 0 ? list[0] : list[(at + by + list.length) % list.length];
}

/** The replay's controls, straight on the picture like the driving HUD. */
export function ReplayOverlay() {
  const world = useGameWorld();
  const { safe } = useStage();
  const t = useTelemetry((s) => ({
    playing: s.replayPlaying,
    timeSec: s.replayTimeSec,
    durationSec: s.replayDurationSec,
    speed: s.replaySpeed,
    camera: s.replayCameraMode,
    slot: s.replayFocusSlot,
    cars: s.replayCars,
    name: s.replayFocusName,
  }));
  const replay = world?.currentReplay ?? null;
  useSyncExternalStore((fn) => replayShelf.subscribe(fn), () => replayShelf.getRevision());
  const kept = replay !== null && replayShelf.isKept(replay);
  const rebuilt = useMemo(() => replay !== null && replay.info.levelVersion !== levelVersion(getLevel(replay.info.levelId)), [replay]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => void replayShelf.load(), []);
  const doing = async (what: () => Promise<string>) => {
    setBusy(true);
    setNote('');
    setNote(await what());
    setBusy(false);
  };

  const end = Math.max(0.1, t.durationSec);
  const now = Math.min(t.timeSec, end);
  const backward = t.speed < 0;
  const camera = (by: 1 | -1) => world?.setReplayCameraMode(stepThrough(CAMERAS, (c) => c.mode === t.camera, by).mode);
  const speed = (by: 1 | -1) => {
    const at = SPEEDS.findIndex((s) => s === t.speed);
    world?.setReplaySpeed(at < 0 ? 1 : SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, at + by))]);
  };

  return (
    <div
      data-hud="replay"
      className="hud-text pointer-events-none absolute inset-0 z-20 flex flex-col justify-between font-semibold"
      style={{ padding: `${safe.top + EDGE_PX}px ${safe.right + EDGE_PX}px ${safe.bottom + EDGE_PX}px ${safe.left + EDGE_PX}px` }}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="truncate text-base">Replay: {replay?.info.title}</div>
          <div className="truncate text-2xl font-bold stage-md:text-3xl">{t.name}</div>
          <div role="status" className="max-w-md text-base leading-tight">{note || (rebuilt && 'The city has been rebuilt since, so cars may drive through things.')}</div>
        </div>
        <div className="flex shrink-0 gap-2">
          <button type="button" disabled={busy || kept || !replay} onClick={() => replay && void doing(async () => KEEP_WORDS[await replayShelf.keep(replay)])} className="hud-button flex h-11 shrink-0 items-center gap-2 rounded-full px-4 text-lg">
            {kept ? <BookmarkCheck className="h-5 w-5" /> : <Bookmark className="h-5 w-5" />} {kept ? 'Kept' : 'Keep'}
          </button>
          <button type="button" disabled={busy || !replay} onClick={() => replay && void doing(async () => SHARE_WORDS[await shareReplay(replay)])} className="hud-button flex h-11 shrink-0 items-center gap-2 rounded-full px-4 text-lg">
            <Share2 className="h-5 w-5" /> Share
          </button>
          <button type="button" onClick={() => world?.exitReplayTheatre()} title="Back to the game (Esc)" className="hud-button flex h-11 shrink-0 items-center gap-2 rounded-full px-4 text-lg">
            <X className="h-5 w-5" /> Close
          </button>
        </div>
      </div>

      <div className="mx-auto w-full max-w-4xl space-y-2">
        <div className="flex items-center gap-3 text-lg">
          <span className="w-16 shrink-0 text-right">{replayClock(now)}</span>
          <input
            type="range"
            min={0}
            max={end}
            step={0.05}
            value={now}
            onChange={(e) => world?.seekReplay(Number(e.target.value))}
            aria-label="Place in the replay"
            aria-valuetext={replayClock(now)}
            className="hud-slider min-w-0 flex-1"
            style={{ ['--done' as string]: `${(now / end) * 100}%` }}
          />
          <span className="w-16 shrink-0">{replayClock(end)}</span>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
          <div className="flex items-center gap-2">
            <Round label="From the start" onClick={() => world?.seekReplay(0)}>
              <SkipBack className="h-5 w-5" />
            </Round>
            <Round label="Play backward" lit={backward && t.playing} onClick={() => world?.setReplaySpeed(BACKWARD)}>
              <Rewind className="h-5 w-5" />
            </Round>
            <Round label={t.playing ? 'Pause' : 'Play'} onClick={() => world?.toggleReplayPlayPause()}>
              {t.playing ? <Pause className="h-6 w-6" /> : <Play className="h-6 w-6" />}
            </Round>
          </div>
          <Stepper what="speed" width="w-12" onStep={speed}>
            {backward ? `-${-t.speed}x` : `${t.speed}x`}
          </Stepper>
          {t.cars.length > 1 && (
            <Stepper what="car" width="w-28" onStep={(by) => world?.cycleReplayFocus(by)}>
              {t.slot === 0 ? 'You' : t.name}
            </Stepper>
          )}
          <Stepper what="camera" width="w-24" onStep={camera}>
            {CAMERAS.find((c) => c.mode === t.camera)?.label}
          </Stepper>
        </div>
      </div>
    </div>
  );
}

function Round({ label, lit = false, onClick, children }: { label: string; lit?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} title={label} aria-label={label} className={`hud-button flex h-11 w-11 items-center justify-center rounded-full ${lit ? 'hud-accent' : ''}`}>
      {children}
    </button>
  );
}

/** One of several, with a button to either side: as easy with a thumb as with a mouse. */
function Stepper({ what, width, onStep, children }: { what: string; width: string; onStep: (by: 1 | -1) => void; children: ReactNode }) {
  return (
    <div className="hud-button flex h-11 items-center rounded-full" role="group" aria-label={what}>
      <button type="button" onClick={() => onStep(-1)} aria-label={`Previous ${what}`} title={`Previous ${what}`} className="flex h-full w-10 cursor-pointer items-center justify-center rounded-l-full">
        <ChevronLeft className="h-5 w-5" />
      </button>
      <span className={`${width} truncate text-center text-lg`} aria-live="polite">
        {children}
      </span>
      <button type="button" onClick={() => onStep(1)} aria-label={`Next ${what}`} title={`Next ${what}`} className="flex h-full w-10 cursor-pointer items-center justify-center rounded-r-full">
        <ChevronRight className="h-5 w-5" />
      </button>
    </div>
  );
}
