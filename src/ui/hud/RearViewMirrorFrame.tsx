import { EyeOff } from 'lucide-react';
import { useLayoutEffect } from 'react';
import { mirrorGlass, mirrorView, type Rect } from '../../game/mirrorLayout';
import { useGameWorld } from '../../hooks';
import type { Stage } from '../stage';
import { useTelemetry } from '../useTelemetry';

/** The rear-view mirror's edge round the view the renderer draws (`mirrorView`), in the place the HUD's layout gives it. Toggled with `KeyU` or its corner button. */
export function RearViewMirrorFrame({ frame, stage }: { frame: Rect | null; stage: Stage }) {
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
    <div className="group pointer-events-none absolute z-10" style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h }}>
      {/* The glass, inset as `mirrorGlass` says, with a thin white edge between two dark ones. */}
      <div className="absolute border-2 border-white shadow-[0_0_0_1.5px_#0b0e11,inset_0_0_0_1.5px_#0b0e11]" style={{ left: '2%', top: '5%', width: '96%', height: '89%' }} />
      <button
        type="button"
        onClick={() => world?.toggleRearViewMirror()}
        className="hud-button hud-text absolute right-[4%] top-[14%] rounded-full p-1 opacity-0 transition-opacity focus:opacity-100 group-hover:opacity-100"
        title="Hide Rear-View Mirror (U)"
        aria-label="Hide rear-view mirror"
      >
        <EyeOff className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
