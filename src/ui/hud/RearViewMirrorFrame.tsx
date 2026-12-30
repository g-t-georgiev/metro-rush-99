import { EyeOff } from 'lucide-react';
import { useLayoutEffect } from 'react';
import { mirrorGlass, mirrorView, type Rect } from '../../game/mirrorLayout';
import { useGameWorld } from '../../hooks';
import type { Stage } from '../stage';
import { useTelemetry } from '../useTelemetry';

/** The rear-view mirror's edge round the view the renderer draws (`mirrorView`), in the place the HUD's layout gives it. Toggled with `KeyU` or its corner button, which shows while the mouse is over the mirror, and always where there are fingers. */
export function RearViewMirrorFrame({ frame, stage, touch }: { frame: Rect | null; stage: Stage; touch: boolean }) {
  const world = useGameWorld();
  const enabled = useTelemetry((s) => s.rearViewMirror);

  useLayoutEffect(() => {
    mirrorView.glass = enabled && frame ? mirrorGlass(frame, stage.width, stage.height) : null;
    return () => {
      mirrorView.glass = null;
    };
  }, [enabled, frame, stage]);

  if (!frame) return null;
  if (!enabled) return null;

  return (
    <div className={`group absolute z-10 ${touch ? 'pointer-events-none' : 'pointer-events-auto'}`} style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h }}>
      {/* The glass, inset as `mirrorGlass` says, with a thin white edge between two dark ones. */}
      <div className="absolute border-2 border-white shadow-[0_0_0_1.5px_#0b0e11,inset_0_0_0_1.5px_#0b0e11]" style={{ left: '2%', top: '5%', width: '96%', height: '89%' }} />
      <button
        type="button"
        onClick={() => world?.toggleRearViewMirror()}
        // `.hud-button` takes its opacity from this variable alone, so an opacity class does nothing.
        className={`hud-button hud-text absolute right-[4%] top-[14%] rounded-full p-1 transition-opacity ${touch ? '' : 'not-group-hover:not-focus:[--button-opacity:0]'}`}
        title="Hide Rear-View Mirror (U)"
        aria-label="Hide rear-view mirror"
      >
        <EyeOff className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
