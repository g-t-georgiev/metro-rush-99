import { useGameEvent } from '../../hooks';
import { INITIAL_NETWORK, INITIAL_STORAGE } from '../initialState';
import { useTelemetry } from '../useTelemetry';

/** Bottom-left key hints plus live network and storage summary (desktop only). */
export function StatusLine() {
  const transmissionMode = useTelemetry((s) => s.transmissionMode);
  const network = useGameEvent('NETWORK_STATUS', INITIAL_NETWORK);
  const storage = useGameEvent('STORAGE_STATUS', INITIAL_STORAGE);

  return (
    <div className="pointer-events-auto hidden md:block bg-slate-950/75 backdrop-blur-sm border border-white/10 px-4 py-3 max-w-md">
      <div className="text-xs text-slate-300 leading-relaxed">
        <span className="font-semibold text-amber-400">Drive:</span> WASD
        <span className="mx-1.5 text-slate-600">/</span>
        <span className="font-semibold text-amber-400">Drift:</span> Space
        <span className="mx-1.5 text-slate-600">/</span>
        <span className="font-semibold text-amber-400">Shift:</span> Q/E ({transmissionMode})
        <span className="mx-1.5 text-slate-600">/</span>
        <span className="font-semibold text-amber-400">Map:</span> Tab
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400 font-mono-tabular">
        <span>
          WS: {network.wsState}
          {network.wsState === 'connected' && network.wsRttMs > 0 ? ` (${network.wsRttMs}ms)` : ''}
        </span>
        <span aria-hidden="true">·</span>
        <span>
          Room: {network.roomId} ({network.peers.length + 1} online)
        </span>
        {network.refused && (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-red-300" role="status">
              {network.refused}
            </span>
          </>
        )}
        {network.netConditions && (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-amber-300" title="The dev server is simulating a slower network">
              Sim net: {network.netConditions.latencyMs}±{Math.round(network.netConditions.jitterMs / 2)}ms,{' '}
              {Math.round(network.netConditions.loss * 100)}% loss
            </span>
          </>
        )}
        {network.authority === 'server' && (
          <>
            <span aria-hidden="true">·</span>
            <span
              className="text-sky-300"
              title="The server runs the cars; yours is predicted here and corrected when the server disagrees"
            >
              Server physics
              {network.prediction
                ? ` (${network.prediction.corrections} fixes, ${network.prediction.pending} unacked)`
                : ''}
            </span>
          </>
        )}
        <span aria-hidden="true">·</span>
        <span>DB: {storage.label}</span>
      </div>
    </div>
  );
}
