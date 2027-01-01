import type { KeyValueStore } from './ProgressionService';

export const FRAME_READOUT_STORAGE_KEY = 'metro_rush_99_frame_readout_v1';
export const FRAME_READOUT_PARAM = 'perf';

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage disabled (private mode, sandboxed iframe)
  }
}

/** Whether what each frame costs is shown, remembered between sessions; it is not at first. `?perf=1` in the address shows it for this visit. */
export class FrameReadoutPreference {
  constructor(private readonly store: KeyValueStore | null = browserStore()) {}

  public load(search = ''): boolean {
    if (new URLSearchParams(search).get(FRAME_READOUT_PARAM) === '1') return true;
    try {
      return this.store?.getItem(FRAME_READOUT_STORAGE_KEY) === 'on';
    } catch {
      return false;
    }
  }

  public save(on: boolean): void {
    try {
      this.store?.setItem(FRAME_READOUT_STORAGE_KEY, on ? 'on' : 'off');
    } catch {
      // Storage full or disabled: the choice lasts for this session only.
    }
  }
}
