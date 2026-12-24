import { useTelemetry } from '../useTelemetry';

/** Big centred line while the car is out of the player's hands: sinking in the river, or busted. */
export function BigNotice() {
  const message = useTelemetry((s) => s.bigMessage);
  if (!message) return null;
  return (
    <div role="status" className="hud-text text-center text-[1.5em] font-bold">
      <div>
        {message}
      </div>
    </div>
  );
}
