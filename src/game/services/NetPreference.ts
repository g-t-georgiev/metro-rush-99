import type { KeyValueStore } from './ProgressionService';

export const NET_STORAGE_KEY = 'metro_rush_99_net_v1';

/** The network settings remembered between sessions. */
export interface NetSettings {
  /**
   * Direct WebRTC links to other players in the room. Off by default: a
   * direct link shows each player's IP address to the others.
   */
  directLinks: boolean;
}

export const DEFAULT_NET_SETTINGS: NetSettings = { directLinks: false };

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage disabled (private mode, sandboxed iframe)
  }
}

/** The player's network choices, remembered between sessions. */
export class NetPreference {
  constructor(private readonly store: KeyValueStore | null = browserStore()) {}

  public load(): NetSettings {
    try {
      const raw = this.store?.getItem(NET_STORAGE_KEY);
      const v = raw ? (JSON.parse(raw) as Partial<NetSettings>) : null;
      return { directLinks: v?.directLinks === true };
    } catch {
      return { ...DEFAULT_NET_SETTINGS };
    }
  }

  public save(settings: NetSettings): void {
    try {
      this.store?.setItem(NET_STORAGE_KEY, JSON.stringify({ directLinks: settings.directLinks === true }));
    } catch {
      // Storage full or disabled: the choice lasts for this session only.
    }
  }
}
