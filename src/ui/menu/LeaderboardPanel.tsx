import { useEffect, useState } from 'react';
import { formatRaceTime, LeaderboardEntryDTO } from '@metro/shared';
import { Ghost, Timer, Trophy } from 'lucide-react';
import { BACKEND_ENABLED } from '../../config/runtime';
import { useGameWorld } from '../../hooks';
import { noBoardWords } from '../onlineWords';
import { useTelemetry } from '../useTelemetry';

/**
 * A race mission's time trial: start one against your own best or a
 * leaderboard ghost, and the mission's leaderboard (fastest checked runs).
 */
export function LeaderboardPanel({ missionId, onStarted }: { missionId: string; onStarted: () => void }) {
  const world = useGameWorld();
  const result = useTelemetry((s) => s.timeTrial?.result?.phase ?? null);
  const [entries, setEntries] = useState<LeaderboardEntryDTO[] | 'loading' | null>('loading');
  const [pb, setPb] = useState<number | null>(null);

  // Reload when the mission changes or a run has just been saved.
  useEffect(() => {
    if (!world) return;
    let live = true;
    void world.timeTrial.leaderboard(missionId).then((e) => live && setEntries(e));
    void world.timeTrial.personalBestMs(missionId).then((t) => live && setPb(t));
    return () => {
      live = false;
    };
  }, [world, missionId, result]);

  const start = (ghost: Parameters<NonNullable<typeof world>['startTimeTrial']>[1]) => {
    if (world?.startTimeTrial(missionId, ghost)) onStarted();
  };

  return (
    <div className="space-y-2 border border-white/10 bg-slate-900/60 p-2.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-400">
          <Timer className="w-3.5 h-3.5" /> Time trial
        </div>
        <span className="text-[11px] text-slate-400 font-mono-tabular">
          {pb !== null ? `Your best ${formatRaceTime(pb)}` : 'No time yet'}
        </span>
      </div>
      <p className="text-[11px] text-slate-400 leading-snug">
        Just you and a ghost: no traffic, police or rivals, and always the standard race.{' '}
        {BACKEND_ENABLED ? 'Finish to post a checked time.' : 'Your best time stays on this device.'}
      </p>
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => start({ kind: 'personal' })}
          className="py-1.5 px-2 text-xs font-semibold bg-amber-500 text-slate-950 cursor-pointer"
        >
          {pb !== null ? 'Race my best' : 'Start'}
        </button>
        <button
          type="button"
          onClick={() => start({ kind: 'none' })}
          className="py-1.5 px-2 text-xs font-medium bg-slate-800 border border-slate-700 text-slate-200 cursor-pointer"
        >
          No ghost
        </button>
      </div>

      <div className="flex items-center gap-1.5 pt-1 text-xs font-semibold text-amber-400">
        <Trophy className="w-3.5 h-3.5" /> Leaderboard
      </div>
      {entries === null ? (
        <div className="text-[11px] text-slate-400">{noBoardWords(BACKEND_ENABLED)}</div>
      ) : entries === 'loading' ? (
        <div className="text-[11px] text-slate-500">Loading…</div>
      ) : entries.length === 0 ? (
        <div className="text-[11px] text-slate-500">No checked times yet. Set the first.</div>
      ) : (
        <ol className="space-y-0.5">
          {entries.map((e, i) => (
            <li key={e.id} className="flex items-center gap-2 text-[11px] font-mono-tabular text-slate-300">
              <span className="w-4 text-right text-slate-500">{i + 1}</span>
              <span className="flex-1 truncate">{e.name}</span>
              <span className="text-amber-300">{formatRaceTime(e.timeMs)}</span>
              <button
                type="button"
                title={`Race ${e.name}'s ghost`}
                aria-label={`Race ${e.name}'s ghost`}
                onClick={() => start({ kind: 'board', ghostId: e.ghostId })}
                className="text-cyan-300 hover:text-white cursor-pointer"
              >
                <Ghost className="w-3.5 h-3.5" />
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
