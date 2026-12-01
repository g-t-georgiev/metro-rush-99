import { Flag, Navigation } from 'lucide-react';
import { useGameWorld } from '../../hooks';
import { formatOrdinal } from '../format';
import { useTelemetry } from '../useTelemetry';

/** Active objective, race standing, clock and bearing to the next checkpoint. */
export function MissionBanner() {
  const world = useGameWorld();
  const { mission, timeOfDay, weather } = useTelemetry((s) => ({
    mission: s.mission,
    timeOfDay: s.timeOfDay,
    weather: s.weather,
  }));

  return (
    <div className="pointer-events-auto flex-1 max-w-sm bg-slate-950/80 backdrop-blur-sm border border-white/10 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Flag className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span className="font-display text-xs sm:text-sm font-bold text-white truncate">{mission.title}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0 font-mono-tabular text-xs sm:text-sm font-bold">
          {mission.totalRacers > 1 && (
            <span className="text-cyan-300">
              {formatOrdinal(mission.racePosition)}/{mission.totalRacers}
            </span>
          )}
          {mission.totalLaps > 1 && (
            <span className="text-slate-300">
              L{mission.lap}/{mission.totalLaps}
            </span>
          )}
          {mission.kind !== 'cruise' && (
            <span
              className={
                mission.timeRemainingSec < 10 && mission.status === 'active' ? 'text-red-400' : 'text-amber-400'
              }
            >
              {mission.timeRemainingSec.toFixed(1)}s
            </span>
          )}
        </div>
      </div>

      {mission.status === 'idle' && mission.kind !== 'cruise' && (
        <div className="mt-1 text-xs font-semibold text-amber-300 font-mono-tabular">
          On the line. Hit the throttle to start the clock.
        </div>
      )}
      {mission.status === 'active' || mission.status === 'idle' ? (
        <div className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-300 font-mono-tabular">
          {mission.kind === 'cruise' ? (
            <span className="text-slate-400">
              Free Roam · {timeOfDay} · {weather}
            </span>
          ) : mission.kind === 'rampage' ? (
            <span>
              Smashed: {mission.smashProgress} / {mission.smashGoal} props
            </span>
          ) : (
            <span className="flex items-center gap-1.5 truncate">
              <Navigation
                className="w-3.5 h-3.5 text-amber-400 shrink-0"
                style={{ transform: `rotate(${mission.bearingRad}rad)` }}
              />
              <span className="truncate">
                CP {mission.checkpointIndex + 1}/{mission.totalCheckpoints}: {mission.targetLabel} (
                {mission.distanceMeters}m)
              </span>
            </span>
          )}

          <button
            type="button"
            onClick={() => world?.cycleMission()}
            className="text-[11px] text-amber-400 hover:underline shrink-0 cursor-pointer"
          >
            Next
          </button>
        </div>
      ) : (
        <div className="mt-1.5 flex items-center justify-between gap-2 text-xs">
          <span className={`font-semibold ${mission.status === 'completed' ? 'text-emerald-400' : 'text-red-400'}`}>
            {mission.status === 'completed'
              ? mission.totalRacers > 1
                ? `Finished ${formatOrdinal(mission.racePosition)} in ${mission.elapsedSec.toFixed(1)}s`
                : `Completed in ${mission.elapsedSec.toFixed(1)}s`
              : mission.failReason === 'wrecked'
                ? 'Wrecked. Race lost'
                : 'Time Expired'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => world?.restartMission()}
              className="px-2 py-0.5 bg-amber-500 text-slate-950 font-semibold cursor-pointer"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => world?.cycleMission()}
              className="px-2 py-0.5 bg-slate-800 text-white cursor-pointer"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
