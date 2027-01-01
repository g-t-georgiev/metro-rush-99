import { MESSAGE_TIMES } from '../../game/content/messageTimes';
import { useNotice } from './useNotice';

/** Says so when a class race puts the player in a car of its class. */
export function ClassRaceNotice() {
  const [swap] = useNotice('CAR_SWAPPED', MESSAGE_TIMES.classRaceSec);
  if (!swap) return null;
  return (
    <div role="status" className="hud-text text-center text-[1em]">
      <div>
        <div className="text-[1.25em] font-bold hud-accent">{swap.classLabel} class race</div>
        <div className="text-[0.875em]">
          {swap.missionTitle} is for {swap.classLabel.toLowerCase()} cars: you're in the {swap.carName}.
        </div>
      </div>
    </div>
  );
}
