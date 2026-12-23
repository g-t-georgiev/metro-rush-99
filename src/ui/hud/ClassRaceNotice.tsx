import { useEffect, useState } from 'react';
import { useGameEventListener } from '../../hooks';
import type { GameEventMap } from '../../game/events/gameEvents';

/** How long the notice shows, ms. */
const SHOW_MS = 3500;

/** Says so when a class race puts the player in a car of its class. */
export function ClassRaceNotice() {
  const [swap, setSwap] = useState<GameEventMap['CAR_SWAPPED'] | null>(null);
  useGameEventListener('CAR_SWAPPED', setSwap);

  useEffect(() => {
    if (!swap) return;
    const timer = setTimeout(() => setSwap(null), SHOW_MS);
    return () => clearTimeout(timer);
  }, [swap]);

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
