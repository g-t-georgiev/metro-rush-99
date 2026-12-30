import { ArrowBigLeft, ArrowBigRight, ArrowLeft, ArrowRight, ChevronDown, ChevronUp, History, Megaphone } from 'lucide-react';
import type { ReactNode } from 'react';
import type { HudButton } from '../ui/hud/hudLayout';

export interface ButtonFace {
  /** For screen readers. */
  label: string;
  /** What it is called where buttons are moved. */
  name: string;
  face: (iconPx: (px: number) => { width: number; height: number; strokeWidth: number }) => ReactNode;
  fontPx: number;
}

const icon = (Icon: typeof ArrowLeft, px: number, className?: string): ButtonFace['face'] => (size) => <Icon {...size(px)} className={className} />;
const signal = 'hud-accent fill-current';

/** What is on each touch button. Sizes are for a layout scale of 1. */
export const BUTTON_FACES: Readonly<Record<HudButton, ButtonFace>> = {
  steerLeft: { label: 'Steer left', name: 'Steer left', face: icon(ArrowLeft, 32), fontPx: 14 },
  steerRight: { label: 'Steer right', name: 'Steer right', face: icon(ArrowRight, 32), fontPx: 14 },
  shiftDown: { label: 'Shift down', name: 'Shift down', face: icon(ChevronDown, 24), fontPx: 14 },
  shiftUp: { label: 'Shift up', name: 'Shift up', face: icon(ChevronUp, 24), fontPx: 14 },
  signalLeft: { label: 'Signal left', name: 'Signal left', face: icon(ArrowBigLeft, 24, signal), fontPx: 14 },
  signalRight: { label: 'Signal right', name: 'Signal right', face: icon(ArrowBigRight, 24, signal), fontPx: 14 },
  gas: { label: 'Accelerate', name: 'Gas', face: () => 'Gas', fontPx: 20 },
  brake: { label: 'Brake or reverse', name: 'Brake', face: () => 'Brake', fontPx: 17 },
  slide: { label: 'Handbrake', name: 'Slide', face: () => 'Slide', fontPx: 15 },
  nitro: { label: 'N2O boost', name: 'N2O', face: () => 'N2O', fontPx: 17 },
  horn: { label: 'Horn', name: 'Horn', face: icon(Megaphone, 20), fontPx: 14 },
  rewind: { label: 'Hold to rewind', name: 'Rewind', face: icon(History, 22), fontPx: 14 },
};

/** A larger or smaller button has its text and icon larger or smaller too. */
export function faceOf(at: HudButton, scale: number): { face: ReactNode; fontSize: number } {
  const { face, fontPx } = BUTTON_FACES[at];
  return { face: face((px) => ({ width: px * scale, height: px * scale, strokeWidth: 2.5 })), fontSize: fontPx * scale };
}
