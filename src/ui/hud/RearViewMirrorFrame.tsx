import { MIRROR_RECT } from '../../game/mirrorLayout';
import { useTelemetry } from '../useTelemetry';

/** The frame around the rear-view mirror the renderer draws into the same spot. */
export function RearViewMirrorFrame() {
  const enabled = useTelemetry((s) => s.rearViewMirror);
  if (!enabled) return null;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute z-10 hidden sm:block rounded-md border-[3px] border-slate-900 ring-1 ring-white/25 shadow-lg shadow-black/50"
      style={{
        left: `${MIRROR_RECT.x * 100}%`,
        top: `${MIRROR_RECT.y * 100}%`,
        width: `${MIRROR_RECT.w * 100}%`,
        height: `${MIRROR_RECT.h * 100}%`,
      }}
    />
  );
}
