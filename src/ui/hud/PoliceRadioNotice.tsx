import { useEffect, useState } from 'react';
import { useGameEventListener } from '../../hooks';
import type { GameEventMap } from '../../game/events/gameEvents';

/** How long a line stays, ms. */
const SHOW_MS = 4000;

/** What the police just said over the radio; a roadblock stands out, there is something to do about it. */
export function PoliceRadioNotice() {
  const [line, setLine] = useState<GameEventMap['POLICE_RADIO'] | null>(null);
  useGameEventListener('POLICE_RADIO', setLine);
  useEffect(() => {
    if (!line) return;
    const timer = setTimeout(() => setLine(null), SHOW_MS);
    return () => clearTimeout(timer);
  }, [line]);
  if (!line) return null;
  return (
    <div role="status" className={`hud-text text-[1em] font-bold ${line.kind === 'block' ? 'hud-accent' : ''}`}>
      {line.text}
    </div>
  );
}
