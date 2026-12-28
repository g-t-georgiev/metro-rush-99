import { useCallback, useEffect, useState } from 'react';
import type { GameEventMap } from '../../game/events/gameEvents';
import { useGameEventListener } from '../../hooks';

/** What a game event last said, for `sec` seconds after it (each new one starts afresh), a way to put it away sooner, and whether it shows. */
export function useNotice<K extends keyof GameEventMap>(event: K, sec: number): [GameEventMap[K] | null, () => void, boolean] {
  const [said, setSaid] = useState<{ what: GameEventMap[K] } | null>(null);
  const clear = useCallback(() => setSaid(null), []);
  useGameEventListener(event, (what) => setSaid({ what }));
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(clear, sec * 1000);
    return () => clearTimeout(timer);
  }, [said, sec, clear]);
  return [said && said.what, clear, said !== null];
}
