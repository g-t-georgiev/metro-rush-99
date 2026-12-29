import { ContentFormat } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { ArrowLeft, Check, FolderOpen, Pencil, Play, Share2, Trash2 } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { REPLAY_RULES } from '@metro/sim/game/content/replayRules';
import { type Replay, ReplayFileError, unpackReplay } from '../../game/replays/replayFile';
import { type KeptReplay, replayShelf } from '../../game/replays/ReplayShelf';
import { REPLAY_EXTENSION, shareReplay } from '../../game/replays/shareReplay';
import { useGameHost, useGameWorld } from '../../hooks';
import { replayClock } from '../hud/ReplayOverlay';
import { FILE_WORDS, SHARE_WORDS } from '../replayWords';

const cityName = (levelId: string) => GAME_CONTENT.get(ContentFormat.Level, levelId)?.name ?? levelId;
const GONE = 'That replay can no longer be read.';

/** The replays kept on this device: watch, rename, share, delete, or open somebody else's. */
export function ReplaysPage({ onClose, onDrive }: { onClose: () => void; onDrive: () => void }) {
  const host = useGameHost();
  const world = useGameWorld();
  useSyncExternalStore((fn) => replayShelf.subscribe(fn), () => replayShelf.getRevision());
  const list = replayShelf.list();
  const picker = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState('');
  /** Reading a file takes a moment: nothing else starts meanwhile. */
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);

  useEffect(() => void replayShelf.load(), []);

  const doing = async (what: () => Promise<string>) => {
    if (busy) return;
    setBusy(true);
    setStatus('');
    setDeleting(null);
    try {
      setStatus(await what());
    } finally {
      setBusy(false);
    }
  };
  const show = async (replay: Replay): Promise<string> => {
    if (!(await host.watchReplay(replay))) {
      return host.getWorld()?.canWatchReplays ? `This device does not have the city ${cityName(replay.info.levelId)}.` : 'Not now: finish the online race first.';
    }
    onDrive();
    return '';
  };
  const watch = (id: string) =>
    doing(async () => {
      const replay = await replayShelf.open(id);
      return replay ? show(replay) : GONE;
    });
  const share = (id: string) =>
    doing(async () => {
      const replay = await replayShelf.open(id);
      return replay ? SHARE_WORDS[await shareReplay(replay)] : GONE;
    });
  const openFile = (file: File) =>
    doing(async () => {
      if (file.size > REPLAY_RULES.fileMb * 1024 * 1024) return FILE_WORDS['too-big'];
      try {
        return await show(await unpackReplay(new Uint8Array(await file.arrayBuffer())));
      } catch (err) {
        return err instanceof ReplayFileError ? FILE_WORDS[err.why] : FILE_WORDS.broken;
      }
    });
  const rename = () => {
    if (renaming) void replayShelf.rename(renaming.id, renaming.title);
    setRenaming(null);
  };

  return (
    <section className="space-y-3" data-testid="replays">
      <div className="flex flex-wrap items-center gap-1.5">
        <Action icon={<ArrowLeft className="h-4 w-4" />} label="Back" onClick={onClose} />
        <Action icon={<FolderOpen className="h-4 w-4" />} label="Open a replay file" disabled={busy} onClick={() => picker.current?.click()} />
        {/* No limit to the file kind: phones hide files whose ending they do not know. */}
        <input
          ref={picker}
          type="file"
          className="hidden"
          aria-label="Replay file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void openFile(file);
          }}
        />
        <span className="ml-auto text-xs text-slate-400">{list?.length ?? 0} of {REPLAY_RULES.kept} kept on this device</span>
      </div>
      <p role="status" className={`text-sm text-amber-300 ${status || busy ? '' : 'hidden'}`}>
        {busy ? 'One moment…' : status}
      </p>

      {list?.length === 0 && (
        <p className="max-w-xl text-sm leading-snug text-slate-300">
          No replays yet. Press Replay after an event, or Watch replay on the Events page, then Keep. To see a friend's, open the .{REPLAY_EXTENSION} or .txt file you got.
        </p>
      )}
      <ul className="space-y-1.5">
        {list?.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 border border-white/10 bg-slate-900/70 px-3 py-2">
            <div className="min-w-0 flex-1 basis-56">
              {renaming?.id === r.id ? (
                <form
                  className="flex gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    rename();
                  }}
                >
                  <input
                    autoFocus
                    type="text"
                    aria-label="Name of the replay"
                    value={renaming.title}
                    maxLength={REPLAY_RULES.titleLength}
                    onChange={(e) => setRenaming({ id: r.id, title: e.target.value })}
                    className="h-11 min-w-0 flex-1 border border-slate-700 bg-slate-900 px-2.5 text-sm font-semibold text-white focus:border-amber-400 focus:outline-none"
                  />
                  <Action icon={<Check className="h-4 w-4" />} name="Save the name" onClick={rename} />
                </form>
              ) : (
                <>
                  <div className="truncate text-sm font-semibold text-white">{r.title}</div>
                  <div className="text-xs text-slate-400">{details(r)}</div>
                </>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Action icon={<Play className="h-4 w-4" />} label="Watch" disabled={busy || !world} onClick={() => void watch(r.id)} />
              <Action icon={<Share2 className="h-4 w-4" />} label="Share" disabled={busy} onClick={() => void share(r.id)} />
              <Action icon={<Pencil className="h-4 w-4" />} name="Rename" onClick={() => setRenaming({ id: r.id, title: r.title })} />
              <Action
                icon={<Trash2 className="h-4 w-4" />}
                label={deleting === r.id ? 'Yes, delete it' : undefined}
                name="Delete"
                onClick={() => {
                  if (deleting === r.id) void replayShelf.remove(r.id);
                  setDeleting(deleting === r.id ? null : r.id);
                }}
              />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function details(r: KeptReplay): string {
  const when = new Date(r.drivenAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
  return `${cityName(r.levelId)}, ${when}, ${replayClock(r.durationSec)}, ${Math.max(0.1, r.bytes / 1024 / 1024).toFixed(1)} MB`;
}

function Action({ icon, label, name, disabled, onClick }: { icon: ReactNode; label?: string; name?: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label ? undefined : name}
      title={name}
      disabled={disabled}
      onClick={onClick}
      className="flex h-11 min-w-11 cursor-pointer items-center justify-center gap-1.5 border border-slate-700 bg-slate-900 px-2.5 text-sm font-semibold text-slate-200 hover:border-amber-400 disabled:cursor-not-allowed disabled:opacity-35"
    >
      {icon}
      {label}
    </button>
  );
}
