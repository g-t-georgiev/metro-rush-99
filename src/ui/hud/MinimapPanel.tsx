import { useState } from 'react';
import { X } from 'lucide-react';
import { Minimap2D } from '../../components/Minimap2D';
import type { CityMapLayout } from '@metro/sim/game/cityBake';
import { useGameEvent, useGameEventListener } from '../../hooks';
import { useTelemetry } from '../useTelemetry';

/** Top-left city minimap (Tab toggles it) and the police pursuit badge. */
export function MinimapPanel() {
  const [visible, setVisible] = useState(true);
  useGameEventListener('MINIMAP_TOGGLE_REQUESTED', () => setVisible((v) => !v));
  const mapLayout = useGameEvent('WORLD_READY')?.mapLayout ?? null;
  const policeChasing = useTelemetry((s) => s.policeChasing);

  return (
    <div className="pointer-events-auto flex flex-col items-start gap-1">
      {visible ? (
        <div className="relative group">
          <LiveMinimap layout={mapLayout} />
          {mapLayout?.attribution && (
            <p className="max-w-[11rem] mt-0.5 text-[9px] leading-tight text-slate-300/80 bg-slate-950/60 px-1" data-testid="map-attribution">
              {mapLayout.attribution}
            </p>
          )}
          <button
            type="button"
            onClick={() => setVisible(false)}
            className="absolute top-0 right-0 rounded-full opacity-80 sm:opacity-0 sm:group-hover:opacity-100 bg-slate-950/80 p-0.5 text-slate-300 hover:text-white cursor-pointer"
            aria-label="Minimize map"
            title="Toggle Minimap (Tab)"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setVisible(true)}
          className="bg-slate-950/80 border border-white/15 px-2.5 py-1 text-xs text-amber-400 font-medium cursor-pointer"
        >
          Show Map (Tab)
        </button>
      )}

      {policeChasing && (
        <div className="bg-red-950/90 border border-red-400/60 px-2.5 py-1 text-[11px] font-bold tracking-wide text-red-200">
          POLICE PURSUIT
        </div>
      )}
    </div>
  );
}

/** Only mounted while the map is shown, so a hidden map costs no re-renders. */
function LiveMinimap({ layout }: { layout: CityMapLayout | null }) {
  const t = useTelemetry((s) => ({
    playerX: s.playerX,
    playerZ: s.playerZ,
    playerHeadingRad: s.playerHeadingRad,
    speedKmh: s.speedKmh,
    drawbridgeOpenRatio: s.drawbridgeOpenRatio,
    mission: s.mission,
    remotePeers: s.remotePeers,
    aiMarkers: s.aiMarkers,
  }));
  return (
    <Minimap2D
      layout={layout}
      playerX={t.playerX}
      playerZ={t.playerZ}
      playerHeadingRad={t.playerHeadingRad}
      speedKmh={t.speedKmh}
      drawbridgeOpenRatio={t.drawbridgeOpenRatio}
      mission={t.mission}
      remotePeers={t.remotePeers}
      aiMarkers={t.aiMarkers}
    />
  );
}
