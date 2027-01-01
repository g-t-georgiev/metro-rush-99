import { ArrowBigLeft, ArrowBigRight, ChevronDown, ChevronsUp, ChevronUp, Disc3, History, Megaphone } from 'lucide-react';
import type { ComponentType, CSSProperties, ReactNode } from 'react';
import { BottleIcon, SkidIcon, SteerIcon } from '../ui/hud/hudIcons';
import type { HudButton } from '../ui/hud/hudLayout';

export interface ButtonFace {
  /** For screen readers. */
  label: string;
  /** What it is called where buttons are moved. */
  name: string;
  Icon: ComponentType<{ className?: string; style?: CSSProperties; strokeWidth?: number }>;
  /** A word under the icon. */
  word?: string;
  /** The icon's color. */
  tint?: string;
  /** The edge's color, and that of the light round it, if any. */
  rim?: string;
  glow?: string;
  /** Times the button's width; the usual sizes otherwise. */
  size?: number;
}

const AMBER = '#ffc02e';
const SteerRight: ButtonFace['Icon'] = (props) => <SteerIcon right {...props} />;
const SignalLeft: ButtonFace['Icon'] = (props) => <ArrowBigLeft fill="currentColor" {...props} />;
const SignalRight: ButtonFace['Icon'] = (props) => <ArrowBigRight fill="currentColor" {...props} />;

/** What is on each touch button. */
export const BUTTON_FACES: Readonly<Record<HudButton, ButtonFace>> = {
  steerLeft: { label: 'Steer left', name: 'Steer left', Icon: SteerIcon, size: 0.96 },
  steerRight: { label: 'Steer right', name: 'Steer right', Icon: SteerRight, size: 0.96 },
  shiftDown: { label: 'Shift down', name: 'Shift down', Icon: ChevronDown },
  shiftUp: { label: 'Shift up', name: 'Shift up', Icon: ChevronUp },
  signalLeft: { label: 'Signal left', name: 'Signal left', Icon: SignalLeft, tint: AMBER },
  signalRight: { label: 'Signal right', name: 'Signal right', Icon: SignalRight, tint: AMBER },
  gas: { label: 'Accelerate', name: 'Gas', Icon: ChevronsUp, word: 'Gas', tint: AMBER, rim: AMBER, glow: '#ff9a1f' },
  brake: { label: 'Brake or reverse', name: 'Brake', Icon: Disc3, word: 'Brake' },
  slide: { label: 'Handbrake', name: 'Slide', Icon: SkidIcon, word: 'Slide' },
  nitro: { label: 'N2O boost', name: 'N2O', Icon: BottleIcon, word: 'N2O', tint: '#8be6ff', rim: '#35c8ff', glow: '#1ea7ff' },
  horn: { label: 'Horn', name: 'Horn', Icon: Megaphone },
  rewind: { label: 'Hold to rewind', name: 'Rewind', Icon: History },
};

/** What a button of this width shows: everything on it grows and shrinks with it. */
export function faceOf(at: HudButton, widthPx: number): { face: ReactNode; fontSize: number } {
  const { Icon, word, tint, size } = BUTTON_FACES[at];
  const px = widthPx * (size ?? (word ? 0.36 : 0.48));
  return {
    face: (
      <>
        <Icon style={{ width: px, height: px, color: tint }} strokeWidth={2.1} />
        {word}
      </>
    ),
    fontSize: Math.max(10, widthPx * 0.205),
  };
}

/** The coloured edge of the two that matter most, and the light round it. */
export function rimOf(at: HudButton, widthPx: number): CSSProperties {
  const { rim, glow } = BUTTON_FACES[at];
  if (!rim || !glow) return {};
  return { borderColor: rim, boxShadow: `0 0 0 1px rgba(11,14,17,.7), 0 0 ${widthPx * 0.16}px ${glow}99, inset 0 0 ${widthPx * 0.2}px ${glow}55` };
}
