import { Map as MapIcon, Menu as MenuIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Rect } from '../../game/mirrorLayout';
import type { HudLayout } from './hudLayout';

interface MenuButtonsProps {
  layout: HudLayout;
  mapKey: string | null;
  onMap: () => void;
  onMenu: () => void;
}

/** Map and Menu at the top right: words and their keys on a desktop, bare icons where there are fingers. */
export function MenuButtons({ layout, mapKey, onMap, onMenu }: MenuButtonsProps) {
  const button = (at: Rect, id: string, label: string, hotkey: string | null, icon: ReactNode, onClick: () => void) => (
    <button
      type="button"
      data-hud={id}
      onClick={onClick}
      aria-label={label}
      className="hud-button hud-text absolute flex items-center justify-center rounded-full font-semibold"
      style={{ left: at.x, top: at.y, width: at.w, height: at.h, fontSize: at.h * 0.5, gap: '0.4em' }}
    >
      {icon}
      {!layout.touch && (
        <>
          <span>{label}</span>
          {hotkey && <span className="text-[0.8em] opacity-75">{hotkey}</span>}
        </>
      )}
    </button>
  );
  const icon = layout.touch ? { width: '50%', height: '50%' } : { width: '1.1em', height: '1.1em' };
  return (
    <>
      {button(layout.mapButton, 'mapButton', 'Map', mapKey, <MapIcon style={icon} />, onMap)}
      {button(layout.menu, 'menu', 'Menu', 'Esc', <MenuIcon style={icon} />, onMenu)}
    </>
  );
}
