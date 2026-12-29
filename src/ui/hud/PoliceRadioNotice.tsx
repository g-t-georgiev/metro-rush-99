import { MESSAGE_TIMES } from '../../game/content/messageTimes';
import { useNotice } from './useNotice';

/** What the police just said over the radio; a roadblock stands out, there is something to do about it. */
export function PoliceRadioNotice() {
  const [line] = useNotice('POLICE_RADIO', MESSAGE_TIMES.policeRadioSec);
  if (!line) return null;
  return (
    <div role="status" className={`hud-text text-[1em] font-bold ${line.kind === 'block' || line.kind === 'block-known' ? 'hud-accent' : ''}`}>
      {line.text}
    </div>
  );
}
