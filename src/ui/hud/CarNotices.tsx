import { useEffect, useState } from 'react';
import { useGameEvent, useGameEventListener } from '../../hooks';
import { INITIAL_NETWORK } from '../initialState';
import { useTelemetry } from '../useTelemetry';

/** Tow countdown while the car is wrecked. */
export function DisabledNotice() {
  // Round to tenths so this re-renders only when the shown number changes.
  const seconds = useTelemetry((s) => Math.ceil(s.disabledTimer * 10) / 10);
  if (seconds <= 0) return null;
  return (
    <div role="status" className="hud-text hud-accent text-[1.25em] font-bold">
      Car wrecked. Roadside repair in {seconds.toFixed(1)} s
    </div>
  );
}

/** How long it says the car was repaired, ms. */
const REPAIRED_MS = 3500;

/** Says why the car drives again after a wreck, and why the damage bar is not empty. */
export function RepairedNotice() {
  const [times, setTimes] = useState(0);
  const [shown, setShown] = useState(false);
  useGameEventListener('CAR_PATCHED_UP', () => {
    setTimes((n) => n + 1);
    setShown(true);
  });
  useEffect(() => {
    if (times === 0) return;
    const timer = setTimeout(() => setShown(false), REPAIRED_MS);
    return () => clearTimeout(timer);
  }, [times]);
  if (!shown) return null;
  return (
    <div role="status" className="hud-text text-[1.25em] font-bold">
      Repaired to half
    </div>
  );
}

/** Why the room let nobody in: a full server or another city. */
export function RoomNotice() {
  const network = useGameEvent('NETWORK_STATUS', INITIAL_NETWORK);
  if (network.wsState !== 'connected' || !network.refused) return null;
  return (
    <div role="status" className="hud-text text-[1em]">
      {network.refused}
    </div>
  );
}
