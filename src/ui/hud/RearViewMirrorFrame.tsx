import { EyeOff } from 'lucide-react';
import { useLayoutEffect } from 'react';
import { mirrorGlass, mirrorView, type Rect } from '../../game/mirrorLayout';
import { useGameWorld } from '../../hooks';
import type { Stage } from '../stage';
import { useTelemetry } from '../useTelemetry';

/** The rear-view mirror's edge round the view the renderer draws (`mirrorView`), in the place the HUD's layout gives it. Toggled with `KeyU`, on touch screens in the toolbar and elsewhere with its corner button, which shows while the mouse is over the mirror. */
export function RearViewMirrorFrame({ frame, stage, touch }: { frame: Rect; stage: Stage; touch: boolean }) {
  const world = useGameWorld();
  const enabled = useTelemetry((s) => s.rearViewMirror);

  useLayoutEffect(() => {
    mirrorView.glass = enabled ? mirrorGlass(frame, stage.width, stage.height) : null;
    return () => {
      mirrorView.glass = null;
    };
  }, [enabled, frame, stage]);

  if (!enabled) return null;

  return (
    <div className={`group absolute z-10 ${touch ? 'pointer-events-none' : 'pointer-events-auto'}`} style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h }}>
      {/* A white edge between two dark ones, the inner one as wide as `mirrorGlass` keeps the glass off it, so that no square corner looks out. */}
      <div className="absolute inset-0 rounded-[8px] border-[1.5px] border-white/95 shadow-[0_0_0_1px_rgba(11,14,17,0.7),inset_0_0_0_2px_#0b0e11,0_2px_8px_rgba(11,14,17,0.45)]" />
      {!touch && <button
        type="button"
        onClick={() => world?.toggleRearViewMirror()}
        // `.hud-button` takes its opacity from this variable alone, so an opacity class does nothing.
        className="hud-button hud-text absolute right-[4%] top-[14%] rounded-full p-1 transition-opacity not-group-hover:not-focus:[--button-opacity:0]"
        title="Hide Rear-View Mirror (U)"
        aria-label="Hide rear-view mirror"
      >
        <EyeOff className="h-3.5 w-3.5" />
      </button>}
    </div>
  );
}
