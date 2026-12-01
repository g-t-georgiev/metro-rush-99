import { useTelemetry } from '../useTelemetry';

/** Big centred line while the car sinks in the river, before it is put back on the bank. */
export function SplashNotice() {
  const message = useTelemetry((s) => s.splashMessage);
  if (!message) return null;
  return (
    <div role="status" className="pointer-events-none absolute inset-x-0 top-[38%] z-20 flex justify-center px-4">
      <div className="bg-slate-950/80 backdrop-blur-sm border border-cyan-300/40 px-4 py-2 font-display text-base sm:text-2xl font-bold text-cyan-200 text-center shadow-lg shadow-black/50">
        {message}
      </div>
    </div>
  );
}
