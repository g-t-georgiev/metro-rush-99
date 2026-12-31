import { Radio } from 'lucide-react';
import { type CSSProperties, useEffect, useState } from 'react';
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
  const alarm = lines.some(({ kind }) => kind === 'block' || kind === 'block-known');
  return (
    <div role="status" className="hud-text hud-glass flex shrink-0 items-center gap-[0.65em] text-left text-[1em] font-medium" style={{ '--glass-edge': alarm ? 'rgba(255, 192, 46, 0.5)' : 'rgba(124, 196, 255, 0.47)' } as CSSProperties}>
      <Radio className={`h-[1.6em] w-[1.6em] shrink-0 ${alarm ? 'hud-accent' : 'text-[#7cc4ff]'}`} />
      <div className="leading-snug">
        {lines.map(({ part, who, text }) => (
          <p key={part}>
            <b className={alarm && part === 'call' ? 'hud-accent' : 'text-[#7cc4ff]'}>{who}</b> {text}
          </p>
        ))}
      </div>
    </div>
  );
}
