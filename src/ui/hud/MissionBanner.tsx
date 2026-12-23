import { formatRaceTime } from '@metro/shared';
import { Flag, Ghost, Navigation, Radio } from 'lucide-react';
import type { GateSplitHud, MissionFailReason, MissionObjectiveHud } from '@metro/sim/game/missions';
import type { TimeTrialResult } from '../../game/timeTrial';
import { stationLabel } from '../../game/content/stations';
import { useGameWorld } from '../../hooks';
import { formatOrdinal } from '../format';
import { useTelemetry } from '../useTelemetry';

/** Active objective, race standing, clock, checkpoint bearing, and live radio station ticker. */
export function MissionBanner() {
  const world = useGameWorld();
  const { mission, timeOfDay, weather, trial, radioStation, stickShiftMode, cleanShifts, overRevEvents, engineHealth, roamers, replayAvailable } =
    useTelemetry((s) => ({
      mission: s.mission,
      timeOfDay: s.timeOfDay,
      weather: s.weather,
      trial: s.timeTrial,
      radioStation: s.radioStation,
      stickShiftMode: s.stickShiftMode,
      cleanShifts: s.cleanShifts,
      overRevEvents: s.overRevEvents,
      engineHealth: s.engineHealth,
      roamers: s.roamers,
      replayAvailable: s.replayAvailable,
    }));

  return (
    <div className="pointer-events-auto w-full max-w-xs sm:max-w-sm bg-slate-950/82 backdrop-blur-sm border border-white/15 px-3 py-2 shadow-[0_8px_24px_rgba(0,0,0,0.5)]">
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

      {trial && (
        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] font-mono-tabular">
          <span className="flex items-center gap-1 text-cyan-300 truncate">
            <Ghost className="w-3.5 h-3.5 shrink-0" />
            {trial.ghost ? `vs ${trial.ghost.name} ${formatRaceTime(trial.ghost.timeMs)}` : 'Time trial, no ghost'}
            {trial.personalBestMs !== null && <span className="text-slate-400"> · PB {formatRaceTime(trial.personalBestMs)}</span>}
          </span>
          <button
            type="button"
            onClick={() => world?.stopTimeTrial()}
            className="text-[11px] text-slate-400 hover:text-white hover:underline shrink-0 cursor-pointer"
          >
            Leave
          </button>
        </div>
      )}
      {trial?.result && (
        <div className="mt-1 text-[11px] font-semibold font-mono-tabular">
          <TrialResultLine result={trial.result} />
        </div>
      )}
      {mission.status === 'idle' && mission.kind !== 'cruise' && (
        <div className="mt-1 text-xs font-semibold text-amber-300 font-mono-tabular">
          On the line. Hit the throttle to start the clock.
        </div>
      )}
      {mission.wrongWay && (
        <div role="alert" className="mt-1 text-xs font-bold text-red-400 font-mono-tabular">
          Wrong way. Turn around
        </div>
      )}
      {mission.split && <SplitLine split={mission.split} />}
      {mission.objective && mission.status !== 'completed' && <ObjectiveLine objective={mission.objective} />}
      {mission.status === 'active' || mission.status === 'idle' ? (
        <div className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-300 font-mono-tabular">
          {mission.kind === 'cruise' ? (
            <span className="text-slate-400 capitalize">
              Free Roam · {timeOfDay} · {weather}
            </span>
          ) : mission.kind === 'escape' || mission.kind === 'stunt' ? (
            <span className="text-slate-400 truncate">{mission.kind === 'escape' ? 'Lose every cop on your tail' : 'Jump and drift for points'}</span>
          ) : mission.kind === 'rampage' ? (
            <span>
              Smashed: {mission.smashProgress} / {mission.smashGoal} props
            </span>
          ) : (
            <span className="flex items-center gap-1.5 truncate">
              <Navigation
                className="w-3.5 h-3.5 text-cyan-400 shrink-0"
                style={{ transform: `rotate(${mission.bearingRad}rad)` }}
              />
              <span className="truncate">
                {mission.kind === 'tail' ? 'Stop' : mission.kind === 'delivery' ? 'Drop' : 'CP'} {mission.checkpointIndex + 1}/
                {mission.totalCheckpoints}: {mission.targetLabel} ({mission.distanceMeters}m)
              </span>
            </span>
          )}

          <div className="flex items-center gap-2 shrink-0">
            {replayAvailable && (
              <button
                type="button"
                onClick={() => world?.enterReplayTheatre()}
                className="text-[11px] text-cyan-300 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                title="Watch Recorded Run in Replay Theatre"
              >
                Replay
              </button>
            )}
            <button
              type="button"
              onClick={() => world?.cycleMission()}
              className="text-[11px] text-amber-400 hover:underline shrink-0 cursor-pointer"
            >
              Next
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-1.5 flex items-center justify-between gap-2 text-xs">
          <span className={`font-semibold ${mission.status === 'completed' ? 'text-emerald-400' : 'text-red-400'}`}>
            {mission.status === 'completed'
              ? mission.totalRacers > 1
                ? `Finished ${formatOrdinal(mission.racePosition)} in ${mission.elapsedSec.toFixed(1)}s`
                : `Completed in ${mission.elapsedSec.toFixed(1)}s`
              : FAIL_TEXT[mission.failReason ?? 'time']}
          </span>
          <div className="flex items-center gap-2">
            {replayAvailable && (
              <button
                type="button"
                onClick={() => world?.enterReplayTheatre()}
                className="px-2 py-0.5 bg-cyan-500 text-slate-950 font-semibold whitespace-nowrap shrink-0 cursor-pointer"
              >
                Replay
              </button>
            )}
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
      {mission.kind === 'cruise' && roamers.challenge && (
        <div className="mt-1.5 border border-orange-400/35 bg-orange-950/30 px-2 py-1 text-[11px] font-mono-tabular flex items-center justify-between gap-2">
          {roamers.challenge.status === 'active' ? (
            <>
              <span className="text-orange-300 font-semibold truncate">
                H2H vs {roamers.challenge.roamerName} ({roamers.challenge.vehicleName})
              </span>
              <span className="text-white font-bold shrink-0">{Math.round(roamers.challenge.distanceRemainingM)}m</span>
            </>
          ) : (
            <span className={`font-bold ${roamers.challenge.status === 'won' ? 'text-emerald-300' : 'text-red-300'}`}>
              H2H {roamers.challenge.status === 'won' ? 'VICTORY' : 'DEFEAT'} vs {roamers.challenge.roamerName}
            </span>
          )}
        </div>
      )}
      {mission.kind === 'cruise' && !roamers.challenge && roamers.candidate && (
        <div className="mt-1.5 border border-amber-400/30 bg-slate-900/70 px-2 py-1 text-[11px] font-mono-tabular flex items-center justify-between gap-2">
          <span className="text-amber-300 truncate">
            {roamers.candidate.roamerName} · {roamers.candidate.vehicleName} ({Math.round(roamers.candidate.distanceM)}m)
          </span>
          <button
            type="button"
            onClick={() => world?.triggerRoamerChallenge()}
            className="text-amber-200 hover:text-white font-bold shrink-0 cursor-pointer"
          >
            [B] Race
          </button>
        </div>
      )}
      {stickShiftMode && (
        <div className="mt-1 flex items-center justify-between text-[10px] font-mono-tabular text-cyan-300">
          <span>
            STICK SHIFT (Q/E) · {cleanShifts} clean shifts
          </span>
          {mission.status === 'completed' && engineHealth >= 80 && overRevEvents <= 2 && (
            <span className="font-bold text-emerald-300">+CLEAN SHIFT BONUS</span>
          )}
        </div>
      )}

      {/* Unified Live Radio Ticker */}
      <div className="mt-1.5 pt-1.5 border-t border-white/10 flex items-center justify-between gap-2 text-[11px] font-mono-tabular">
        <span className="flex items-center gap-1.5 text-slate-300 truncate">
          <Radio className="w-3 h-3 text-cyan-400 shrink-0" />
          <span className="truncate">{stationLabel(radioStation)}</span>
        </span>
        <button
          type="button"
          onClick={() => world?.cycleRadio()}
          className="text-[10px] text-cyan-300 hover:text-amber-300 whitespace-nowrap shrink-0 cursor-pointer"
          title="Cycle Radio Station (N)"
        >
          Tune (N)
        </button>
      </div>
    </div>
  );
}

/** Why a mission was lost, as the banner says it. */
const FAIL_TEXT: Record<MissionFailReason, string> = {
  time: 'Time Expired',
  wrecked: 'Wrecked. Race lost',
  cargo: 'Cargo destroyed',
  busted: 'Busted',
  lost: 'Lost them',
  spotted: 'Spotted. They made you',
};

/** The time at the gate just passed, and how it compares with the best run (or the ghost). */
function SplitLine({ split }: { split: GateSplitHud }) {
  const { deltaSec } = split;
  return (
    <div className="mt-1 flex items-center justify-between gap-2 text-xs font-mono-tabular">
      <span className="text-slate-300 truncate">{split.label}</span>
      <span className="shrink-0 text-slate-200">
        {formatRaceTime(split.timeSec * 1000)}
        {deltaSec !== null && (
          <span className={`ml-1.5 font-semibold ${deltaSec <= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
            {deltaSec <= 0 ? '-' : '+'}
            {Math.abs(deltaSec).toFixed(2)}
          </span>
        )}
      </span>
    </div>
  );
}

/** A mission kind's own progress: cargo, stunt score, the bust meter, the tail distance. */
function ObjectiveLine({ objective }: { objective: MissionObjectiveHud }) {
  const tone = objective.danger ? 'text-red-400' : 'text-emerald-300';
  return (
    <div className="mt-1 text-xs font-mono-tabular">
      <div className="flex items-center justify-between gap-2">
        <span className="text-slate-300">{objective.label}</span>
        <span className={`font-semibold ${tone}`}>{objective.value}</span>
      </div>
      {objective.meter !== null && (
        <div className="mt-0.5 h-1 bg-slate-800">
          <div
            className={`h-full ${objective.danger ? 'bg-red-500' : 'bg-emerald-400'}`}
            style={{ width: `${Math.round(Math.min(1, Math.max(0, objective.meter)) * 100)}%` }}
          />
        </div>
      )}
    </div>
  );
}

/** Where a finished time trial stands: being checked, on the board, kept here only, waiting for the server, refused or given up. */
function TrialResultLine({ result }: { result: TimeTrialResult }) {
  switch (result.phase) {
    case 'checking':
      return <span className="text-slate-300">{formatRaceTime(result.timeMs)}: checking with the server…</span>;
    case 'saved':
      return (
        <span className="text-emerald-400">
          {formatRaceTime(result.timeMs)}: {result.personalBest ? 'new best, ' : ''}#{result.rank} on the leaderboard
        </span>
      );
    case 'local':
      return (
        <span className="text-emerald-400">
          {formatRaceTime(result.timeMs)}
          {result.personalBest ? ': new personal best' : ''} (no leaderboard offline)
        </span>
      );
    case 'queued':
      return (
        <span className="text-amber-300">
          {formatRaceTime(result.timeMs)}
          {result.personalBest ? ': new personal best' : ''}. Offline: posted to the leaderboard when you're back online
        </span>
      );
    case 'refused':
      return <span className="text-red-400">{formatRaceTime(result.timeMs)} not posted: {result.reason}</span>;
    case 'aborted':
      return <span className="text-red-400">Run void: {result.reason}. Retry to go again.</span>;
  }
}
