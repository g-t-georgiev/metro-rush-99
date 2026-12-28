import { MESSAGE_TIMES } from '../../game/content/messageTimes';
import { useNotice } from './useNotice';

/** The player has just picked a street racer to race. */
export function RaceOnNotice() {
  const [race, , shown] = useNotice('STREET_RACE_STARTED', MESSAGE_TIMES.raceOnSec);
  if (!shown || !race) return null;
  return (
    <div role="status" className="hud-text hud-accent text-[1.5em] font-bold">
      Race {race.name}!
    </div>
  );
}
