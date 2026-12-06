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
    <div role="status" className="pointer-events-none absolute inset-x-0 top-[32%] z-20 flex justify-center px-4">
      <div className="bg-slate-950/80 backdrop-blur-sm border border-sky-300/40 px-4 py-2 text-center shadow-lg shadow-black/50">
        <div className="font-display text-base sm:text-xl font-bold text-sky-200">{swap.classLabel} class race</div>
        <div className="text-xs text-sky-100/70">
          {swap.missionTitle} is for {swap.classLabel.toLowerCase()} cars: you're in the {swap.carName}.
        </div>
      </div>
    </div>
  );
}
