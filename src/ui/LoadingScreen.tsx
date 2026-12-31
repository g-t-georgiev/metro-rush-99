import { useEffect, useState } from 'react';
import { getLevel } from '@metro/sim/game/content/levels';
import { buildLine } from '../game/loading/buildParts';
import { useGameEvent, useHostState } from '../hooks/gameHooks';
import { MapCredit } from './MapCredit';

/** A rebuild shorter than this shows nothing at all. */
const SHOW_AFTER_MS = 150;

/** Covers the game while its world is built: the city, how far it is, and what it is doing. */
export function LoadingScreen() {
  const loading = useHostState().status === 'loading';
  // Before the first world there is nothing to look at meanwhile.
  const first = useGameEvent('WORLD_READY') === undefined;
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setLate(true), SHOW_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [loading]);
  return loading && (first || late) ? <LoadingBar /> : null;
}

function LoadingBar() {
  const build = useGameEvent('BUILD_PROGRESS');
  const percent = Math.floor((build?.progress ?? 0) * 100);
  const level = build && getLevel(build.city.levelId);
  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-[#0b0e12] p-6 font-hud text-white">
      <div className="w-full max-w-md">
        <h1 className="truncate text-3xl font-bold stage-md:text-4xl">{level?.name ?? ''}</h1>
        <div
          role="progressbar"
          aria-label="Loading the city"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="mt-4 h-1.5 overflow-hidden rounded-full bg-white/15"
        >
          <div className="h-full origin-left bg-[#ffc02e]" style={{ transform: `scaleX(${build?.progress ?? 0})` }} />
        </div>
        <p className="mt-3 h-6 text-lg text-slate-300">{build ? buildLine(build.part) : ''}</p>
      </div>
      <MapCredit text={level?.attribution} className="absolute inset-x-6 bottom-6 text-center text-sm text-slate-300" />
    </div>
  );
}

/** The world could not be built, or the graphics card is away. */
export function HostProblem() {
  const { status, errorMessage } = useHostState();
  if (status !== 'error' && status !== 'context-lost') return null;
  const failed = status === 'error';
  return (
    <div role="alert" className="absolute inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[#0b0e12] p-6 font-hud text-white">
      <div className="w-full max-w-md">
        <h1 className="text-3xl font-bold">{failed ? 'The city could not be loaded' : 'Graphics paused'}</h1>
        <p className="mt-2 line-clamp-4 break-words text-lg text-slate-300">
          {failed ? errorMessage : 'The graphics card stopped for a moment. The game goes on as soon as it is back.'}
        </p>
        {failed && (
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 h-11 cursor-pointer rounded-full bg-[#ffc02e] px-7 text-xl font-bold text-[#0b0e11] hover:bg-[#ffd15c]"
          >
            Reload
          </button>
        )}
      </div>
    </div>
  );
}
