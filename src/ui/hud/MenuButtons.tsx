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

/** Map and Menu at the top right: with their keys where there is a keyboard. */
export function MenuButtons({ layout, mapKey, onMap, onMenu }: MenuButtonsProps) {
  const button = (at: Rect, id: string, label: string, hotkey: string | null, icon: ReactNode, onClick: () => void) => (
    <button
      type="button"
      data-hud={id}
      onClick={onClick}
      aria-label={label}
      className="hud-button hud-touch hud-text absolute flex items-center justify-center rounded-full font-semibold"
      style={{ left: at.x, top: at.y, width: at.w, height: at.h, fontSize: layout.font.line, gap: '0.4em' }}
    >
      {icon}
      <span>{label}</span>
      {!layout.touch && hotkey && <kbd className="rounded-[3px] border border-white/70 px-[0.3em] text-[0.76em] leading-snug [font-family:inherit]">{hotkey}</kbd>}
    </button>
  );
  const icon = { width: layout.menu.h * 0.5, height: layout.menu.h * 0.5 };
  return (
    <>
      {button(layout.mapButton, 'mapButton', 'Map', mapKey, <MapIcon style={icon} />, onMap)}
      {button(layout.menu, 'menu', 'Menu', 'Esc', <MenuIcon style={icon} />, onMenu)}
    </>
  );
}
