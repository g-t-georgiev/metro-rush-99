import { useState } from 'react';
import { Minimap2D } from '../../components/Minimap2D';
import type { CityMapLayout } from '@metro/sim/game/cityBake';
import { useGameEvent, useGameEventListener } from '../../hooks';
import { useTelemetry } from '../useTelemetry';
import type { HudLayout } from './hudLayout';

/** The round map (Tab hides it, a click opens the world map) and the map data credit, which stays up either way. */
export function MinimapPanel({ layout, onOpenWorldMap }: { layout: HudLayout; onOpenWorldMap: () => void }) {
  const [visible, setVisible] = useState(true);
  useGameEventListener('MINIMAP_TOGGLE_REQUESTED', () => setVisible((v) => !v));
  const mapLayout = useGameEvent('WORLD_READY')?.mapLayout ?? null;
  const { map, credit, scale } = layout;

  return (
    <>
      {visible && (
        <button
          type="button"
          data-hud="minimap"
          onClick={onOpenWorldMap}
          className="pointer-events-auto absolute cursor-pointer rounded-full focus-visible:outline-3 focus-visible:outline-[#ffc02e]"
          style={{ left: map.x, top: map.y, width: map.w, height: map.h }}
          title="Open World Map & Fast Travel (Y)"
        >
          <LiveMinimap layout={mapLayout} sizePx={map.w} />
        </button>
      )}
      {mapLayout?.attribution && (
        <p
          className="hud-text absolute overflow-hidden"
          style={{ left: credit.x, top: credit.y, maxWidth: credit.w, maxHeight: credit.h, fontSize: Math.max(8, Math.min(12, 10 * scale)), lineHeight: 1.1 }}
          data-testid="map-attribution"
        >
          {mapLayout.attribution}
        </p>
      )}
    </>
  );
}

/** Only mounted while the map is shown, so a hidden map costs no re-renders. */
function LiveMinimap({ layout, sizePx }: { layout: CityMapLayout | null; sizePx: number }) {
  const t = useTelemetry((s) => ({
    playerX: s.playerX,
    playerZ: s.playerZ,
    playerHeadingRad: s.playerHeadingRad,
    speedKmh: s.speedKmh,
    drawbridgeOpenRatio: s.drawbridgeOpenRatio,
    mission: s.mission,
    gpsPath: s.gpsPath,
    remotePeers: s.remotePeers,
    aiMarkers: s.aiMarkers,
    roamerChallenge: s.roamers.challenge,
  }));
  return <Minimap2D layout={layout} sizePx={sizePx} {...t} />;
}
