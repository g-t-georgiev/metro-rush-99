import type { GraphicsQuality } from '../../engine/renderer';
import type { KeyValueStore } from './ProgressionService';

export const DRAWN_SIZE_STORAGE_KEY = 'metro_rush_99_drawn_size_v1';

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage disabled (private mode, sandboxed iframe)
  }
}

/** The size that the automatic sharpness found for this device, for each graphics quality, so that the next start begins there. */
export class DrawnSizePreference {
  constructor(private readonly store: KeyValueStore | null = browserStore()) {}

  /** The share of the full width and height, or null when none was found yet. */
  public load(quality: GraphicsQuality): number | null {
    const share = this.all()[quality];
    return typeof share === 'number' ? share : null;
  }

  public save(quality: GraphicsQuality, share: number): void {
    if (this.load(quality) === share) return;
    try {
      this.store?.setItem(DRAWN_SIZE_STORAGE_KEY, JSON.stringify({ ...this.all(), [quality]: share }));
    } catch {
      // Storage full or disabled: the next start finds it again.
    }
  }

  private all(): Record<string, unknown> {
    try {
      const saved: unknown = JSON.parse(this.store?.getItem(DRAWN_SIZE_STORAGE_KEY) ?? 'null');
      return typeof saved === 'object' && saved !== null ? (saved as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
}
