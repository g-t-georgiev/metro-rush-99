import { useEffect, useRef, useState } from 'react';
import { Minimap2D } from '../../components/Minimap2D';
import type { CityMapLayout } from '@metro/sim/game/cityBake';
import { useGameEvent, useGameEventListener } from '../../hooks';
import type { RadioMark } from '../minimap/radioMark';
import { useTelemetry } from '../useTelemetry';
import type { HudLayout } from './hudLayout';

/** The round map (Tab hides it, a click opens the full one) and the map data credit, which stays up either way. */
export function MinimapPanel({ layout, onOpenMap }: { layout: HudLayout; onOpenMap: () => void }) {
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
          onClick={onOpenMap}
          className="pointer-events-auto absolute cursor-pointer rounded-full focus-visible:outline-3 focus-visible:outline-[#ffc02e]"
          style={{ left: map.x, top: map.y, width: map.w, height: map.h }}
          title="Open the map (M)"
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
    streetFinish: s.streetFinish,
  }));
  const radioMarks = useRef<RadioMark[]>([]);
  useEffect(() => {
    radioMarks.current = [];
  }, [layout]);
  useGameEventListener('POLICE_RADIO', ({ kind, place }) => {
    if (place) radioMarks.current.push({ ...place, block: kind === 'block' || kind === 'block-known', sinceMs: performance.now() });
  });
  return <Minimap2D layout={layout} sizePx={sizePx} radioMarks={radioMarks} {...t} />;
}
