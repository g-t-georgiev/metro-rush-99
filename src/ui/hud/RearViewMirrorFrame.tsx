import { Eye, EyeOff } from 'lucide-react';
import { MIRROR_RECT } from '../../game/mirrorLayout';
import { useGameWorld } from '../../hooks';
import { useTelemetry } from '../useTelemetry';

/**
 * Option A tapered, beveled automotive rear-view mirror frame aligned to
 * `MIRROR_RECT` (where WebGLRenderSystem renders the mirror inset). Toggleable
 * with `KeyU` or the corner button.
 */
export function RearViewMirrorFrame() {
  const world = useGameWorld();
  const enabled = useTelemetry((s) => s.rearViewMirror);

  if (!enabled) {
    return (
      <div className="pointer-events-auto hidden sm:flex absolute top-[8.8%] left-1/2 -translate-x-1/2 z-10">
        <button
          type="button"
          onClick={() => world?.toggleRearViewMirror()}
          className="flex items-center gap-1.5 bg-slate-950/85 backdrop-blur-sm border border-white/15 px-2.5 py-1 text-[11px] font-mono-tabular text-slate-300 hover:text-cyan-300 hover:border-cyan-400/50 transition-colors cursor-pointer"
          title="Show Rear-View Mirror (U)"
        >
          <Eye className="w-3.5 h-3.5 text-cyan-400" />
          <span>Mirror (U)</span>
        </button>
      </div>
    );
  }

  return (
    <div
      className="pointer-events-none absolute z-10 hidden sm:block group"
      style={{
        left: `${MIRROR_RECT.x * 100}%`,
        top: `${MIRROR_RECT.y * 100}%`,
        width: `${MIRROR_RECT.w * 100}%`,
        height: `${MIRROR_RECT.h * 100}%`,
      }}
    >
      {/* Tapered beveled housing border overlay */}
      <svg
        viewBox="0 0 400 100"
        preserveAspectRatio="none"
        aria-hidden="true"
        className="w-full h-full drop-shadow-[0_10px_22px_rgba(0,0,0,0.85)]"
      >
        <defs>
          <linearGradient id="mirror-bezel" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#334155" />
            <stop offset="45%" stopColor="#0f172a" />
            <stop offset="100%" stopColor="#020617" />
          </linearGradient>
        </defs>
        {/* Outer housing mask around the rectangular WebGL mirror viewport */}
        <path
          d="M 10,0 L 390,0 L 400,16 L 392,94 Q 390,100 380,100 L 20,100 Q 10,100 8,94 L 0,16 Z M 10,7 L 10,92 L 390,92 L 390,7 Z"
          fill="url(#mirror-bezel)"
          fillRule="evenodd"
        />
        <path
          d="M 10,0 L 390,0 L 400,16 L 392,94 Q 390,100 380,100 L 20,100 Q 10,100 8,94 L 0,16 Z"
          fill="none"
          stroke="rgba(255,255,255,0.22)"
          strokeWidth="1.5"
        />
        <rect
          x="10"
          y="7"
          width="380"
          height="85"
          fill="none"
          stroke="rgba(6,182,212,0.25)"
          strokeWidth="1"
        />
      </svg>

      {/* Subtle corner toggle control */}
      <button
        type="button"
        onClick={() => world?.toggleRearViewMirror()}
        className="pointer-events-auto absolute top-1.5 right-2 opacity-0 group-hover:opacity-100 focus:opacity-100 bg-slate-950/85 border border-white/15 px-1.5 py-0.5 text-[10px] font-mono-tabular text-slate-300 hover:text-amber-300 transition-opacity flex items-center gap-1 cursor-pointer"
        title="Hide Rear-View Mirror (U)"
      >
        <EyeOff className="w-3 h-3" />
        <span>U</span>
      </button>
    </div>
  );
}
