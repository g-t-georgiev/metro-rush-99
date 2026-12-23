import { useGameEvent } from '../../hooks';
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
