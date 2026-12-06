import { useEffect, useRef, useState } from 'react';
import { findStation, stationLabel } from '../../game/content/stations';
import { useTelemetry } from '../useTelemetry';

/** How long the dial shows after a station change, ms. */
const SHOW_MS = 3000;

/** The radio dial: shown for a moment when the station changes (N, or the World tab). */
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
    const timer = setTimeout(() => setShown(null), SHOW_MS);
    return () => clearTimeout(timer);
  }, [station]);

  if (!shown) return null;
  const tagline = findStation(shown)?.tagline;
  return (
    <div role="status" className="pointer-events-none absolute inset-x-0 top-[24%] z-20 flex justify-center px-4">
      <div className="bg-slate-950/80 backdrop-blur-sm border border-amber-300/40 px-4 py-2 text-center shadow-lg shadow-black/50">
        <div className="font-display text-base sm:text-xl font-bold text-amber-200">📻 {stationLabel(shown)}</div>
        {tagline && <div className="text-xs text-amber-100/70">{tagline}</div>}
      </div>
    </div>
  );
}
