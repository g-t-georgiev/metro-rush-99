import { useMemo } from 'react';
import type { Stage } from '../stage';
import { hudLayout, type HudLayout } from './hudLayout';

/** The HUD's layout for the stage as it is now. */
export function useHudLayout(touch: boolean, stage: Stage): HudLayout {
  return useMemo(() => hudLayout({ width: stage.width, height: stage.height, safe: stage.safe, touch }), [stage, touch]);
}
