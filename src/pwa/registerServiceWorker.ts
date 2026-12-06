/**
 * Registers the service worker (roadmap 6.2) in a production build and
 * tracks what the player should hear about it:
 *
 * - 'offline-ready': the first install finished; the game now starts
 *   with no network.
 * - 'update-ready': a newer build is installed and waiting. `applyUpdate()`
 *   tells it to take over and reloads once it has, so the page never runs
 *   half old, half new.
 *
 * The dev server registers nothing: a worker would serve stale modules.
 */

/** Must equal `SKIP_WAITING` in `swRoutes.ts` (not imported: the worker bundle must not share a chunk with the page). */
export const SKIP_WAITING_MESSAGE = 'metro-rush:skip-waiting';

export type ServiceWorkerNotice = 'none' | 'offline-ready' | 'update-ready';

/** The parts of the browser's service worker objects used here, so tests can pass fakes. */
export interface WorkerLike {
  state: string;
  postMessage(message: unknown): void;
  addEventListener(type: 'statechange', fn: () => void): void;
}
export interface RegistrationLike {
  installing: WorkerLike | null;
  waiting: WorkerLike | null;
  active: WorkerLike | null;
  addEventListener(type: 'updatefound', fn: () => void): void;
  update(): Promise<unknown>;
}
export interface ServiceWorkerContainerLike {
  controller: WorkerLike | null;
  register(url: string, options: { scope: string }): Promise<RegistrationLike>;
  addEventListener(type: 'controllerchange', fn: () => void): void;
}

export class ServiceWorkerUpdates {
  private notice: ServiceWorkerNotice = 'none';
  private waiting: WorkerLike | null = null;
  private reloading = false;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly container: ServiceWorkerContainerLike | null,
    private readonly reload: () => void,
  ) {}

  public async register(baseUrl: string): Promise<RegistrationLike | null> {
    const container = this.container;
    if (!container) return null;
    // A page that had no worker yet is about to get its first: that is "ready offline", not an update.
    const firstInstall = container.controller === null;
    container.addEventListener('controllerchange', () => {
      if (this.waiting && !this.reloading) {
        this.reloading = true;
        this.reload();
      }
    });
    const reg = await container.register(`${baseUrl}sw.js`, { scope: baseUrl });
    if (reg.waiting && container.controller) this.offerUpdate(reg.waiting);
    const track = (worker: WorkerLike) => {
      worker.addEventListener('statechange', () => {
        if (worker.state !== 'installed') return;
        if (container.controller && !firstInstall) this.offerUpdate(worker);
        else this.set('offline-ready');
      });
    };
    if (reg.installing) track(reg.installing);
    reg.addEventListener('updatefound', () => {
      if (reg.installing) track(reg.installing);
    });
    return reg;
  }

  public getNotice(): ServiceWorkerNotice {
    return this.notice;
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Switch to the waiting build; the page reloads when it has taken over. */
  public applyUpdate(): void {
    this.waiting?.postMessage(SKIP_WAITING_MESSAGE);
  }

  public dismiss(): void {
    this.set('none');
  }

  private offerUpdate(worker: WorkerLike): void {
    this.waiting = worker;
    this.set('update-ready');
  }

  private set(notice: ServiceWorkerNotice): void {
    if (this.notice === notice) return;
    this.notice = notice;
    for (const fn of this.listeners) fn();
  }
}

function browserContainer(): ServiceWorkerContainerLike | null {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  return navigator.serviceWorker as unknown as ServiceWorkerContainerLike;
}

export const serviceWorkerUpdates = new ServiceWorkerUpdates(browserContainer(), () => window.location.reload());

/** How often a long session looks for a new build, besides each time the tab comes back into view. */
const UPDATE_CHECK_MS = 60 * 60 * 1000;

/** Called once at startup. */
export function startServiceWorker(): void {
  if (!import.meta.env.PROD) {
    // A worker left by a production build on this origin (say localhost:3000) would serve that old build over the dev server.
    navigator.serviceWorker
      ?.getRegistrations()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .catch(() => undefined);
    return;
  }
  serviceWorkerUpdates
    .register(import.meta.env.BASE_URL ?? '/')
    .then((reg) => {
      if (!reg) return;
      const check = () => {
        if (navigator.onLine) reg.update().catch(() => undefined);
      };
      window.setInterval(check, UPDATE_CHECK_MS);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check();
      });
    })
    .catch((err: unknown) => {
      console.warn('[pwa] service worker not registered; the game still runs, just not offline', err);
    });
}
