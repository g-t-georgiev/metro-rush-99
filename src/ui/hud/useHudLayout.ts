import { useMemo, useSyncExternalStore } from 'react';
import { type ButtonLook, buttonPreference, type Held } from '../../game/services/ButtonPreference';
import type { Stage } from '../stage';
import { hudLayout, type HudLayout, type HudScreen } from './hudLayout';
import { type ButtonBoard, withOwnButtons } from './ownButtons';

/** How see-through the touch buttons are and where the player put them. */
export function useButtonLook(): ButtonLook {
  return useSyncExternalStore(buttonPreference.subscribe, buttonPreference.get, buttonPreference.get);
}

/** The HUD's layout for the stage as it is now (`gears`: with the buttons for gears or signals), with the touch buttons where the player put them. */
export function useHudLayout(touch: boolean, stage: Stage, gears = false): { layout: HudLayout; board: ButtonBoard; held: Held } {
  const { own: all } = useButtonLook();
  const held: Held = stage.width >= stage.height ? 'wide' : 'tall';
  const own = all[held];
  const { usual, screen } = useMemo(() => {
    const at: HudScreen = { width: stage.width, height: stage.height, safe: stage.safe, touch, gears };
    return { usual: hudLayout(at), screen: at };
  }, [stage, touch, gears]);
  return useMemo(() => ({ layout: withOwnButtons(usual, screen, own), board: { usual, screen, own }, held }), [usual, screen, own, held]);
}
