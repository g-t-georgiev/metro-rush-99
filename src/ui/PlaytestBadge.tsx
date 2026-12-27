import { useSyncExternalStore } from 'react';
import type { PlaytestSession } from '../game/playtestSession';

/** Shows that the game is play-testing the editor's level, and why a change from the editor did not load. */
export function PlaytestBadge({ session }: { session: PlaytestSession }) {
  const status = useSyncExternalStore(
    (l) => session.subscribe(l),
    () => session.getStatus(),
  );
  return (
    <div
      className="fixed top-2 left-1/2 -translate-x-1/2 z-50 max-w-[90cqw] pointer-events-none bg-slate-950/85 border border-amber-400/70 px-3 py-1 text-xs text-amber-200 font-mono"
      data-testid="playtest-badge"
    >
      <div>
        Play-test{status.levelName ? `: ${status.levelName}` : ''}
        {status.reloads > 0 ? ` · reloaded ×${status.reloads}` : ''}
      </div>
      {status.errors.slice(0, 3).map((e) => (
        <div key={e} className="text-rose-300 break-words">
          {e}
        </div>
      ))}
    </div>
  );
}
