import { useEffect, useState } from 'react';
import type { GameEventMap } from '../../game/events/gameEvents';
import { MESSAGE_TIMES } from '../../game/content/messageTimes';
import { useGameEventListener } from '../../hooks';

type Line = GameEventMap['POLICE_RADIO'];

/** What the police just said over the radio, the answer under the call; a roadblock stands out, there is something to do about it. */
export function PoliceRadioNotice() {
  const [lines, setLines] = useState<readonly Line[]>([]);
  useGameEventListener('POLICE_RADIO', (line) => setLines((said) => (line.part === 'answer' && said[0]?.kind === line.kind ? [said[0], line] : [line])));
  useEffect(() => {
    if (lines.length === 0) return;
    const timer = setTimeout(() => setLines([]), MESSAGE_TIMES.policeRadioSec * 1000);
    return () => clearTimeout(timer);
  }, [lines]);
  if (lines.length === 0) return null;
  return (
    <div role="status" className="hud-text text-center text-balance text-[1em] font-bold">
      {lines.map(({ kind, part, who, text }) => (
        <p key={part} className={part === 'call' && (kind === 'block' || kind === 'block-known') ? 'hud-accent' : ''}>
          {who}: {text}
        </p>
      ))}
    </div>
  );
}
