import { useCallback, useEffect, useState } from 'react';
import { RunRecordDTO } from '@metro/shared';
import { StorageDriverType } from '@metro/storage';
import { Database, Network, Trash2, Wifi } from 'lucide-react';
import { BACKEND_ENABLED } from '../../config/runtime';
import { GameWorld } from '../../game/gameWorld';
import { openRoomId } from '../../network/sessionParams';
import { useGameEvent, useGameEventListener, useGameWorld } from '../../hooks';
import { offlineWords } from '../onlineWords';
import { INITIAL_NETWORK, INITIAL_STORAGE } from '../initialState';

const DRIVERS = [
  { id: 'indexeddb', label: 'IndexedDB' },
  { id: 'remote-http', label: 'SQLite API' },
  { id: 'memory', label: 'Memory' },
] as const;

/** Multiplayer room, storage driver and saved runs. */
export function OnlinePage() {
  const world = useGameWorld();
  const network = useGameEvent('NETWORK_STATUS', INITIAL_NETWORK);
  const storage = useGameEvent('STORAGE_STATUS', INITIAL_STORAGE);

  // Start the form from the live session so reopening the panel keeps the current room.
  const cityRoom = openRoomId(world?.citySelection.levelId ?? 'midtown');
  const [roomInput, setRoomInput] = useState(network.roomId || cityRoom);
  const [callsignInput, setCallsignInput] = useState(network.callsign || 'Kestrel-01');
  const [runs, setRuns] = useState<RunRecordDTO[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshRuns = useCallback(async (target: GameWorld) => {
    try {
      setRuns(await target.storage.listTopRuns(10));
    } catch {
      setRuns([]);
    }
  }, []);

  useEffect(() => {
    if (world && storage.state === 'connected') void refreshRuns(world);
    // Only on mount and when the world is swapped; later updates come from the listener below.
  }, [world, refreshRuns]);

  useGameEventListener('STORAGE_STATUS', (snap) => {
    if (snap.state === 'connected' && world) void refreshRuns(world);
  });

  const runStorageAction = async (action: (w: GameWorld) => Promise<unknown>, success: string, failure: string) => {
    if (!world) return;
    setBusy(true);
    setNotice(null);
    try {
      await action(world);
      await refreshRuns(world);
      setNotice(success);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : failure);
    } finally {
      setBusy(false);
    }
  };

  const offline = offlineWords(network.wsState);

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    if (!world) return;
    const cleanRoom = roomInput.trim() || cityRoom;
    const cleanCallsign = callsignInput.trim() || 'Kestrel-01';
    world.realtime.joinRoom(cleanRoom, cleanCallsign, [0.92, 0.22, 0.14]);
  };

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-400">
            <Network className="w-4 h-4" />
            <span>Room</span>
          </h3>
          <span className="text-xs text-slate-400">
            {network.wsState === 'connected'
              ? `Room ${network.roomId}, ${network.peers.length + 1} online${network.wsRttMs > 0 ? `, ${network.wsRttMs} ms` : ''}`
              : (offline?.state ?? 'connecting')}
          </span>
        </div>

        {offline && <p className="text-xs text-amber-200">{offline.why}</p>}

        <form onSubmit={handleJoinRoom} className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-xs text-slate-400">
              Callsign
              <input
                type="text"
                value={callsignInput}
                onChange={(e) => setCallsignInput(e.target.value)}
                maxLength={20}
                className="mt-1 w-full bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-white focus:border-amber-400 focus:outline-none"
              />
            </label>
            <label className="block text-xs text-slate-400">
              Room ID
              <input
                type="text"
                value={roomInput}
                onChange={(e) => setRoomInput(e.target.value)}
                maxLength={32}
                className="mt-1 w-full bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-white focus:border-amber-400 focus:outline-none"
              />
            </label>
          </div>
          <button
            type="submit"
            disabled={!BACKEND_ENABLED}
            className="w-full py-2 px-3 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
          >
            Join / Sync Room
          </button>
          <p className="text-xs text-slate-500">
            A room plays one city, set by its first driver. Joining a room on another city loads that city.
          </p>
        </form>

        <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={network.directLinks}
            disabled={!world || network.authority === 'server'}
            onChange={(e) => world?.setDirectLinks(e.target.checked)}
            className="mt-0.5 accent-amber-400"
          />
          <span>
            Direct connections (WebRTC)
            <span className="block text-slate-500">
              Can make other cars move more smoothly. Shares your IP address with the other players in the room
              who also turn it on. The server still decides positions, collisions and results.
              {network.authority === 'server' ? ' Not used while the server runs the cars.' : ''}
            </span>
          </span>
        </label>

        <div className="border-t border-white/10 pt-2 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-300 font-mono-tabular">
            <span>{network.callsign} (You)</span>
            <span className="text-slate-400">{network.localPeerId ?? offline?.state ?? 'connecting'}</span>
          </div>
          {network.peers.length === 0 ? (
            !offline && <p className="text-xs text-slate-500">Open a second tab to see other players' cars in this city.</p>
          ) : (
            network.peers.map((peer) => (
              <div
                key={peer.peerId}
                className="flex items-center justify-between text-xs bg-slate-900/80 border border-white/5 px-2.5 py-1.5 font-mono-tabular"
              >
                <span className="text-slate-200 truncate max-w-[140px]">{peer.name}</span>
                <span className="flex items-center gap-2 text-slate-400">
                  <Wifi className="w-3 h-3 text-amber-400" />
                  <span>
                    {peer.activeTransport === 'webrtc' ? 'WebRTC' : 'WS'} · {peer.lastSnapshot?.speedKmh ?? 0} km/h
                  </span>
                </span>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="space-y-3 border-t border-white/10 pt-4">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-400">
            <Database className="w-4 h-4" />
            <span>Saved runs</span>
          </h3>
          <span className="text-xs font-mono-tabular text-slate-400">{storage.latencyMs} ms</span>
        </div>

        <div className={`grid ${BACKEND_ENABLED ? 'grid-cols-3' : 'grid-cols-2'} gap-1.5`}>
          {DRIVERS.filter((item) => BACKEND_ENABLED || item.id !== 'remote-http').map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={busy}
              onClick={() =>
                void runStorageAction(
                  (w) => w.switchStorageDriver(item.id as StorageDriverType),
                  `Connected to ${item.id}`,
                  'Adapter switch failed',
                )
              }
              className={`py-1.5 px-2 text-xs font-medium border transition-colors cursor-pointer ${
                storage.driver === item.id
                  ? 'bg-amber-500 border-amber-400 text-slate-950 font-semibold'
                  : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="text-xs text-slate-400 font-mono-tabular flex items-center justify-between">
          <span>State: {storage.state}</span>
          <span>
            Runs: {storage.recordCounts.runs} · Profiles: {storage.recordCounts.profiles}
          </span>
        </div>

        {notice && (
          <div className="text-xs text-amber-300 bg-slate-900 border border-amber-500/30 px-2.5 py-1.5">{notice}</div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void runStorageAction(
                (w) => w.saveCurrentRun(callsignInput.trim() || 'Kestrel-01'),
                'Run saved to active database',
                'Failed to save run',
              )
            }
            className="flex-1 py-2 px-3 bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-medium text-white transition-colors cursor-pointer"
          >
            Save Run Snapshot
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              // The SQLite server only allows clearing with an admin token, so this can fail.
              void runStorageAction((w) => w.storage.clearStore('runs'), 'Cleared saved run history', 'Could not clear runs')
            }
            className="p-2 bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-red-400 transition-colors cursor-pointer"
            title="Clear Saved Runs"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-slate-300">Saved Run Records</div>
          {runs.length === 0 ? (
            <p className="text-xs text-slate-500">No runs saved yet in {storage.label}.</p>
          ) : (
            runs.map((run) => (
              <div
                key={run.id}
                className="flex items-center justify-between text-xs bg-slate-900/80 border border-white/5 px-2.5 py-1.5 font-mono-tabular"
              >
                <span className="text-slate-200 truncate max-w-[135px]">{run.playerName}</span>
                <span className="text-slate-400">
                  {run.propsSmashed}p · {run.topSpeedKmh} km/h
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
