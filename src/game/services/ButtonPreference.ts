import type { HudButton } from '../../ui/hud/hudLayout';
import type { OwnButton, OwnButtons } from '../../ui/hud/ownButtons';
import { TOUCH_BUTTONS } from '../content/touchButtons';
import type { KeyValueStore } from './ProgressionService';

export const BUTTONS_STORAGE_KEY = 'metro_rush_99_buttons_v1';

/** Screens held sideways and upright have their own places. */
export type Held = 'wide' | 'tall';

export interface ButtonLook {
  /** How solid the buttons are, 0..1. */
  opacity: number;
  own: Readonly<Record<Held, OwnButtons>>;
}

const BUTTONS: Readonly<Record<HudButton, true>> = { steerLeft: true, steerRight: true, brake: true, gas: true, slide: true, nitro: true, horn: true, rewind: true, shiftDown: true, shiftUp: true, signalLeft: true, signalRight: true };
const USUAL: ButtonLook = { opacity: TOUCH_BUTTONS.opacities[0], own: { wide: {}, tall: {} } };

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage disabled (private mode, sandboxed iframe)
  }
}

const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});
const share = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1;

/** The places that make sense; any other button has its usual one. */
function places(saved: unknown): OwnButtons {
  const out: OwnButtons = {};
  for (const [name, value] of Object.entries(record(saved))) {
    const { side, x, y, size } = record(value);
    if (!Object.hasOwn(BUTTONS, name) || (side !== 'left' && side !== 'right') || !share(x) || !share(y)) continue;
    if (typeof size !== 'number' || !(size > 0 && size < 10)) continue;
    out[name as HudButton] = { side, x, y, size } satisfies OwnButton;
  }
  return out;
}

/** How see-through the touch buttons are and where the player put them, remembered on the device. */
export class ButtonPreference {
  private look: ButtonLook;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly store: KeyValueStore | null = browserStore()) {
    this.look = this.load();
  }

  /** The same object until something changes. */
  public readonly get = (): ButtonLook => this.look;

  public readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  public setOpacity(opacity: number): void {
    this.set({ ...this.look, opacity });
  }

  public setOwn(held: Held, own: OwnButtons): void {
    this.set({ ...this.look, own: { ...this.look.own, [held]: own } });
  }

  private set(look: ButtonLook): void {
    this.look = look;
    try {
      this.store?.setItem(BUTTONS_STORAGE_KEY, JSON.stringify(look));
    } catch {
      // Storage full or disabled: the choice lasts for this session only.
    }
    for (const listener of this.listeners) listener();
  }

  private load(): ButtonLook {
    try {
      const saved = record(JSON.parse(this.store?.getItem(BUTTONS_STORAGE_KEY) ?? 'null'));
      const own = record(saved.own);
      return {
        opacity: TOUCH_BUTTONS.opacities.find((o) => o === saved.opacity) ?? USUAL.opacity,
        own: { wide: places(own.wide), tall: places(own.tall) },
      };
    } catch {
      return USUAL;
    }
  }
}

/** The page's one. */
export const buttonPreference = new ButtonPreference();
