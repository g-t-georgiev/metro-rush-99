import { useEffect, useRef, useState } from 'react';
import { MESSAGE_TIMES } from '../../game/content/messageTimes';
import { findStation, stationLabel } from '../../game/content/stations';
import { useTelemetry } from '../useTelemetry';

/** The radio dial: shown for a moment when the station changes (N, or the menu's Settings). */
export function RadioNotice() {
  const station = useTelemetry((s) => s.radioStation);
  const [shown, setShown] = useState<string | null>(null);
  const first = useRef(true);

  useEffect(() => {
    // The station the game starts on is not news.
    if (first.current) {
      first.current = false;
      return;
    }
    setShown(station);
    const timer = setTimeout(() => setShown(null), MESSAGE_TIMES.stationSec * 1000);
    return () => clearTimeout(timer);
  }, [station]);

  if (!shown) return null;
  const tagline = findStation(shown)?.tagline;
  return (
    <div role="status" className="hud-text text-center text-[1em]">
      <div>
        <div className="text-[1.25em] font-bold hud-accent">📻 {stationLabel(shown)}</div>
        {tagline && <div className="text-[0.875em]">{tagline}</div>}
      </div>
    </div>
  );
}
