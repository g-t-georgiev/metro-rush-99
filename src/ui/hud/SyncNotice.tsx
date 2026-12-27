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
    <div role="status" className="hud-text text-center text-[1em]">
      <div>
        <div className="font-bold hud-accent">
          Back online: {synced.reports.length === 1 ? 'your offline run was' : `${synced.reports.length} offline runs were`} sent to the leaderboard
        </div>
        {shown.map((r, i) => (
          <div key={i} className={r.verdict.ok ? '' : 'hud-accent'}>
            {line(r)}
          </div>
        ))}
        {more > 0 && <div>and {more} more</div>}
      </div>
    </div>
  );
}
