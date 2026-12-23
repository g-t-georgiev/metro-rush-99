import { useTelemetry } from '../useTelemetry';

/** Big centred line while the car sinks in the river, before it is put back on the bank. */
export function SplashNotice() {
  const message = useTelemetry((s) => s.splashMessage);
  if (!message) return null;
  return (
    <div role="status" className="hud-text text-center text-[1.5em] font-bold">
      <div>
        {message}
      </div>
    </div>
  );
}
