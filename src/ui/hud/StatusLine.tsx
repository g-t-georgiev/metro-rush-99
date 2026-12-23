import { useGameEvent } from '../../hooks';
import { INITIAL_NETWORK } from '../initialState';
import { useTelemetry } from '../useTelemetry';

/** Bottom-left compact key hints and active multiplayer room badge (desktop only). */
export function StatusLine() {
  const transmissionMode = useTelemetry((s) => s.transmissionMode);
  const network = useGameEvent('NETWORK_STATUS', INITIAL_NETWORK);

  return (
    <div className="pointer-events-auto hidden md:block bg-slate-950/75 backdrop-blur-sm border border-white/10 px-3.5 py-2 max-w-md">
      <div className="text-[11px] text-slate-300 leading-relaxed font-mono-tabular">
        <span className="font-semibold text-amber-400">WASD</span> Drive
        <span className="mx-1.5 text-slate-600">·</span>
        <span className="font-semibold text-amber-400">Space</span> Drift
        <span className="mx-1.5 text-slate-600">·</span>
        <span className="font-semibold text-amber-400">Q/E</span> Shift ({transmissionMode})
        <span className="mx-1.5 text-slate-600">·</span>
        <span className="font-semibold text-amber-400">X</span> Rewind
        <span className="mx-1.5 text-slate-600">·</span>
        <span className="font-semibold text-amber-400">Y</span> Map
        <span className="mx-1.5 text-slate-600">·</span>
        <span className="font-semibold text-amber-400">Esc</span> Menu
      </div>

      {network.wsState === 'connected' && (
        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-400 font-mono-tabular">
          <span className="text-cyan-300">
            Room {network.roomId} · {network.peers.length + 1} online
          </span>
          {network.wsRttMs > 0 && <span>{network.wsRttMs}ms</span>}
          {network.refused && (
            <span className="text-red-300" role="status">
              {network.refused}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
