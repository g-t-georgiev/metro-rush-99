import { useEffect, useState } from 'react';
import type { TelemetrySnapshot } from '../../game/telemetry';
import { useTelemetry } from '../useTelemetry';

const countOf = (s: Readonly<TelemetrySnapshot>) => (s.duel?.phase === 'count' ? Math.max(1, s.duel.leftSec) : s.duel?.phase === 'racing' ? 0 : null);

/** 3, 2, 1, GO before a race with another player, over the road while both drive on. */
export function DuelCount() {
  const count = useTelemetry(countOf);
  const [go, setGo] = useState(false);
  useEffect(() => {
    if (count !== 0) return;
    setGo(true);
    const timer = setTimeout(() => setGo(false), 1000);
    return () => clearTimeout(timer);
  }, [count]);
  if (count === null || (count === 0 && !go)) return null;
  return (
    <div role="status" className="hud-text text-[3em] font-bold">
      {count > 0 ? count : 'GO!'}
    </div>
  );
}
