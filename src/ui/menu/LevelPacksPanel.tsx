import { useState, useSyncExternalStore } from 'react';
import { Download, RefreshCw, Trash2 } from 'lucide-react';
import { levelPacks, PackEntry } from '../../game/content/levelPacks';
import { BACKEND_ENABLED } from '../../config/runtime';
import { useGameEvent, useGameHost } from '../../hooks';

/** Re-renders when downloads or the server's list change. */
export function useLevelPacksRevision(): number {
  return useSyncExternalStore(
    (fn) => levelPacks.subscribe(fn),
    () => levelPacks.getRevision(),
    () => 0,
  );
}

function sizeLabel(bytes: number | null): string {
  if (bytes === null) return '';
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const STATE_LABEL: Record<PackEntry['state'], string> = {
  current: 'On this device',
  update: 'New layout on the server',
  available: 'On the server',
  kept: 'Downloaded',
};

/** Cities the game server hands out (roadmap 6.4): download, update, remove. */
export function LevelPacksPanel() {
  useLevelPacksRevision();
  const host = useGameHost();
  const city = useGameEvent('WORLD_READY')?.city ?? host.getCity();
  const [failure, setFailure] = useState<string | null>(null);
  const entries = levelPacks.entries().filter((e) => e.state !== 'current' || e.downloaded);

  if (!BACKEND_ENABLED && entries.length === 0) return null;

  const install = async (id: string) => {
    setFailure(null);
    const result = await levelPacks.install(id);
    if (!result.ok) setFailure(result.error);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <div className="text-xs font-semibold text-amber-400">Downloadable cities</div>
        {BACKEND_ENABLED && (
          <button
            type="button"
            onClick={() => void levelPacks.refresh()}
            className="text-slate-400 hover:text-amber-300 cursor-pointer"
            title="Ask the server again"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
      {entries.length === 0 ? (
        <p className="text-xs text-slate-500">{levelPacks.error ?? 'Every city on the server is on this device.'}</p>
      ) : (
        entries.map((e) => {
          const busy = levelPacks.isBusy(e.id);
          const driving = city.levelId === e.id;
          return (
            <div key={e.id} className="flex items-center justify-between gap-2 bg-slate-900/80 border border-white/5 px-2.5 py-1.5 text-xs">
              <div className="min-w-0">
                <div className="text-slate-200 truncate">{e.name}</div>
                <div className="text-slate-500">
                  {STATE_LABEL[e.state]}
                  {e.bytes !== null && e.state !== 'current' ? ` · ${sizeLabel(e.bytes)}` : ''}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {(e.state === 'available' || e.state === 'update') && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void install(e.id)}
                    className="flex items-center gap-1 px-2 py-1 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    {busy ? '…' : e.state === 'update' ? 'Update' : 'Download'}
                  </button>
                )}
                {e.downloaded && (
                  <button
                    type="button"
                    disabled={busy || driving}
                    onClick={() => void levelPacks.remove(e.id)}
                    className="p-1 text-slate-400 hover:text-red-300 disabled:opacity-40 cursor-pointer"
                    title={driving ? 'Drive another city to remove this one' : e.bundled ? 'Go back to the layout the game came with' : 'Remove from this device'}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          );
        })
      )}
      {failure && <p className="text-xs text-red-400">{failure}</p>}
    </div>
  );
}
