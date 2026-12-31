import { Radio } from 'lucide-react';
import { type CSSProperties, useRef, useState } from 'react';
import type { GameEventMap } from '../../game/events/gameEvents';
import { MESSAGE_TIMES } from '../../game/content/messageTimes';
import { useGameEventListener } from '../../hooks';

type Line = GameEventMap['POLICE_RADIO'] & { id: number };

/** More at once than this nobody reads while driving: the oldest makes room. */
const MOST_LINES = 3;

/** What the police say over the radio: a box for every line, the newest at the bottom, each gone after its own time. */
export function PoliceRadioNotice() {
  const [lines, setLines] = useState<readonly Line[]>([]);
  const said = useRef(0);
  useGameEventListener('POLICE_RADIO', (line) => {
    const id = ++said.current;
    setLines((shown) => [...shown, { ...line, id }].slice(-MOST_LINES));
    setTimeout(() => setLines((shown) => shown.filter((other) => other.id !== id)), MESSAGE_TIMES.policeRadioSec * 1000);
  });
  if (lines.length === 0) return null;
  return (
    <div role="log" className="flex shrink-0 flex-col gap-[3px]">
      {lines.map((line) => (
        <RadioLine key={line.id} line={line} />
      ))}
    </div>
  );
}

/** The call for a roadblock stands out, there is something to do about it. */
function RadioLine({ line: { kind, part, who, text } }: { line: Line }) {
  const alarm = part === 'call' && (kind === 'block' || kind === 'block-known');
  return (
    <div className="hud-text hud-glass flex items-center gap-[0.65em] text-left text-[1em] font-medium" style={{ '--glass-edge': alarm ? 'rgba(255, 192, 46, 0.5)' : 'rgba(124, 196, 255, 0.47)' } as CSSProperties}>
      <Radio className={`h-[1.3em] w-[1.3em] shrink-0 ${alarm ? 'hud-accent' : 'text-[#7cc4ff]'}`} />
      <p className="leading-snug">
        <b className={alarm ? 'hud-accent' : 'text-[#7cc4ff]'}>{who}</b> {text}
      </p>
    </div>
  );
}
