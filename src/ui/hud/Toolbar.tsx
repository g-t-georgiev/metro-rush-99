import { Camera } from 'lucide-react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import { useGameWorld } from '../../hooks';
import { useTelemetry } from '../useTelemetry';
import { MirrorIcon, SmallMapIcon } from './hudIcons';
import type { HudLayout } from './hudLayout';

interface ToolbarProps {
  layout: HudLayout;
  /** How solid it is, as the other touch buttons. */
  opacity: number;
  mapShown: boolean;
  onToggleMap: () => void;
}

/** Touch screens: the next camera, and the mirror and the small map on or off. */
export function Toolbar({ layout: { tools }, opacity, mapShown, onToggleMap }: ToolbarProps) {
  const world = useGameWorld();
  const mirror = useTelemetry((s) => s.rearViewMirror);
  if (!tools) return null;
  const size = { width: tools.h * 0.5, height: tools.h * 0.5 };
  const button = (label: string, icon: ReactNode, press: () => void, on?: boolean) => (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      // With a thumb on the gas a second finger gives no click, only pointer events; a keyboard gives only the click.
      onPointerDown={(e: PointerEvent) => {
        e.preventDefault();
        press();
      }}
      onClick={(e) => e.detail === 0 && press()}
      className={`hud-touch pointer-events-auto relative flex h-full flex-1 touch-none items-center justify-center not-first:border-l not-first:border-white/30 active:bg-white/25 ${on === false ? '[&>svg]:opacity-40' : ''}`}
    >
      {icon}
      {on && <span className="absolute bottom-[9%] h-0.5 rounded-full bg-[#35c8ff]" style={{ width: tools.h * 0.42 }} />}
    </button>
  );
  return (
    <div
      data-hud="tools"
      className="hud-button hud-text pointer-events-none absolute z-20 flex items-center overflow-hidden rounded-full"
      style={{ left: tools.x, top: tools.y, width: tools.w, height: tools.h, '--button-opacity': opacity } as CSSProperties}
    >
      {button('Next camera', <Camera style={size} />, () => world?.cycleCamera())}
      {button('Rear-view mirror', <MirrorIcon style={size} />, () => world?.toggleRearViewMirror(), mirror)}
      {button('Small map', <SmallMapIcon style={size} />, onToggleMap, mapShown)}
    </div>
  );
}
