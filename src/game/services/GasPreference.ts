import type { TouchGas } from '../../engine/input';
import type { KeyValueStore } from './ProgressionService';

export const GAS_STORAGE_KEY = 'metro_rush_99_touch_gas_v1';

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage disabled (private mode, sandboxed iframe)
  }
}

/** Who works the gas on a touch screen, remembered between sessions; the thumb does at first. */
export class GasPreference {
  constructor(private readonly store: KeyValueStore | null = browserStore()) {}

  public load(): TouchGas {
    try {
      return this.store?.getItem(GAS_STORAGE_KEY) === 'auto' ? 'auto' : 'hand';
    } catch {
      return 'hand';
    }
  }

  public save(gas: TouchGas): void {
    try {
      this.store?.setItem(GAS_STORAGE_KEY, gas);
    } catch {
      // Storage full or disabled: the choice lasts for this session only.
    }
  }
}
