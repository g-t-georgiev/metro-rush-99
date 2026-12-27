/** The parts of the page the lock uses, so tests can pass a fake. */
export interface LockHost {
  readonly fullscreen: boolean;
  readonly installed: boolean;
  /** Null where the browser has no such thing (iPhone browsers). */
  requestFullscreen: (() => Promise<void>) | null;
  exitFullscreen: (() => Promise<void>) | null;
  lockLandscape: (() => Promise<void>) | null;
}

/**
 * Holds the screen in landscape where the browser can (Android). It only may
 * from a tap, and in a browser tab only in full screen. False means it could
 * not, and `stageFor` turns the picture instead.
 */
export async function lockLandscape(host: LockHost): Promise<boolean> {
  if (!host.lockLandscape) return false;
  let entered = false;
  try {
    if (!host.fullscreen && !host.installed) {
      if (!host.requestFullscreen) return false;
      await host.requestFullscreen();
      entered = true;
    }
    await host.lockLandscape();
    return true;
  } catch {
    // Full screen was only for the lock.
    if (entered) await host.exitFullscreen?.().catch(() => undefined);
    return false;
  }
}

export function browserLockHost(installed: boolean): LockHost {
  const root = document.documentElement;
  // `lock` is missing from some DOM typings and from some browsers.
  const orientation = window.screen.orientation as (ScreenOrientation & { lock?: (to: string) => Promise<void> }) | undefined;
  return {
    get fullscreen() {
      return document.fullscreenElement !== null;
    },
    installed,
    requestFullscreen: typeof root.requestFullscreen === 'function' ? () => root.requestFullscreen({ navigationUI: 'hide' }) : null,
    exitFullscreen: typeof document.exitFullscreen === 'function' ? () => document.exitFullscreen() : null,
    lockLandscape: typeof orientation?.lock === 'function' ? () => orientation.lock!('landscape') : null,
  };
}
