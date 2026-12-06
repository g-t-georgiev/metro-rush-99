/**
 * The browser's "install this app" offer (roadmap 6.1). Chromium browsers
 * fire `beforeinstallprompt` once the page meets the install rules (a web
 * app manifest with icons, served over HTTPS); the game keeps the event and
 * shows its own Install button instead of the browser's mini-infobar.
 * Safari has no such event: there the player uses Share → Add to Home Screen.
 */

/** The non-standard event Chromium fires; not in the DOM typings. */
export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type InstallState =
  /** Already running as an installed app. */
  | 'installed'
  /** The browser offered to install: `promptInstall()` shows its dialog. */
  | 'available'
  /** No offer (yet): another browser, already installed, or not eligible. */
  | 'unavailable';

/** The parts of `window` the prompt uses, so tests can pass a fake. */
export interface InstallHost {
  addEventListener(type: string, listener: (e: Event) => void): void;
  matchMedia?(query: string): { matches: boolean };
  navigator?: { standalone?: boolean };
}

export class InstallPrompt {
  private deferred: BeforeInstallPromptEvent | null = null;
  private installed: boolean;
  private readonly listeners = new Set<() => void>();

  constructor(host: InstallHost | null = typeof window !== 'undefined' ? (window as unknown as InstallHost) : null) {
    this.installed = host ? runsInstalled(host) : false;
    host?.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferred = e as BeforeInstallPromptEvent;
      this.emit();
    });
    host?.addEventListener('appinstalled', () => {
      this.deferred = null;
      this.installed = true;
      this.emit();
    });
  }

  public getState(): InstallState {
    if (this.installed) return 'installed';
    return this.deferred ? 'available' : 'unavailable';
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Shows the browser's install dialog; true when the player accepted. The offer is used up either way. */
  public async promptInstall(): Promise<boolean> {
    const offer = this.deferred;
    if (!offer) return false;
    this.deferred = null;
    this.emit();
    await offer.prompt();
    const choice = await offer.userChoice;
    return choice.outcome === 'accepted';
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

/** Started from the home screen or an app window rather than a browser tab. */
export function runsInstalled(host: InstallHost): boolean {
  const media = (q: string) => host.matchMedia?.(q).matches ?? false;
  return media('(display-mode: fullscreen)') || media('(display-mode: standalone)') || host.navigator?.standalone === true;
}

/** One per page: created at startup so the browser's early offer is not missed. */
export const installPrompt = new InstallPrompt();
