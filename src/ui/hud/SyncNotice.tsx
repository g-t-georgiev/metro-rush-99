import { useEffect, useState } from 'react';
import { ContentFormat } from '@metro/content';
import { formatRaceTime } from '@metro/shared';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import type { GameEventMap } from '../../game/events/gameEvents';
import type { OutboxReport } from '../../game/services/RunOutbox';
import { useGameEventListener } from '../../hooks';

/** How long the notice shows, ms. */
const SHOW_MS = 7000;

function missionTitle(levelId: string, missionId: string): string {
  return GAME_CONTENT.get(ContentFormat.Level, levelId)?.missions.find((m) => m.id === missionId)?.title ?? missionId;
}

function line(r: OutboxReport): string {
  const what = `${missionTitle(r.levelId, r.missionId)} ${formatRaceTime(r.timeMs)}`;
  return r.verdict.ok ? `${what}: #${r.verdict.rank}${r.verdict.personalBest ? ', new best' : ''}` : `${what}: not posted (${r.verdict.reason})`;
}

/** Back online: what the server made of the time trials won while offline. */
export function SyncNotice() {
  const [synced, setSynced] = useState<GameEventMap['RUNS_SYNCED'] | null>(null);
  useGameEventListener('RUNS_SYNCED', setSynced);

  useEffect(() => {
    if (!synced) return;
    const timer = setTimeout(() => setSynced(null), SHOW_MS);
    return () => clearTimeout(timer);
  }, [synced]);

  if (!synced) return null;
  const shown = synced.reports.slice(0, 3);
  const more = synced.reports.length - shown.length;
  return (
    <div role="status" className="pointer-events-none absolute inset-x-0 bottom-28 z-30 flex justify-center px-4">
      <div className="bg-slate-950/90 backdrop-blur-sm border border-emerald-300/40 px-4 py-2 text-xs text-slate-100 shadow-lg shadow-black/50">
        <div className="font-semibold text-emerald-300">
          Back online: {synced.reports.length === 1 ? 'your offline run was' : `${synced.reports.length} offline runs were`} sent to the leaderboard
        </div>
        {shown.map((r, i) => (
          <div key={i} className={r.verdict.ok ? 'text-slate-200' : 'text-red-300'}>
            {line(r)}
          </div>
        ))}
        {more > 0 && <div className="text-slate-400">and {more} more</div>}
      </div>
    </div>
  );
}
