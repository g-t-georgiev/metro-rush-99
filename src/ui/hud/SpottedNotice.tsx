import { MESSAGE_TIMES } from '../../game/content/messageTimes';
import { useNotice } from './useNotice';

/** A police car has just seen the player and gives chase. */
export function SpottedNotice() {
  const [, , shown] = useNotice('POLICE_SPOTTED', MESSAGE_TIMES.spottedSec);
  if (!shown) return null;
  return (
    <div role="status" className="hud-text hud-accent text-[1.5em] font-bold">
      Spotted by the police!
    </div>
  );
}
