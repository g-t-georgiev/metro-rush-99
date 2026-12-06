import { useEffect, useSyncExternalStore } from 'react';
import { serviceWorkerUpdates } from '../../pwa/registerServiceWorker';

/** How long "ready offline" stays up, ms. */
const OFFLINE_READY_MS = 4000;

/** "Ready to play offline" after the first install; "new version" with a restart button when an update waits. */
export function UpdateNotice() {
  const notice = useSyncExternalStore(
    (fn) => serviceWorkerUpdates.subscribe(fn),
    () => serviceWorkerUpdates.getNotice(),
    () => 'none' as const,
  );

  useEffect(() => {
    if (notice !== 'offline-ready') return;
    const timer = setTimeout(() => serviceWorkerUpdates.dismiss(), OFFLINE_READY_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  if (notice === 'none') return null;
  return (
    <div role="status" className="pointer-events-none absolute inset-x-0 bottom-28 z-30 flex justify-center px-4">
      <div className="pointer-events-auto flex items-center gap-3 bg-slate-950/90 backdrop-blur-sm border border-amber-300/40 px-4 py-2 text-xs text-slate-100 shadow-lg shadow-black/50">
        {notice === 'offline-ready' ? (
          <span>Saved on this device: single player now works offline.</span>
        ) : (
          <>
            <span>A new version of Metro Rush 99 is ready.</span>
            <button
              type="button"
              onClick={() => serviceWorkerUpdates.applyUpdate()}
              className="px-2.5 py-1 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold cursor-pointer"
            >
              Restart
            </button>
            <button
              type="button"
              onClick={() => serviceWorkerUpdates.dismiss()}
              className="px-2 py-1 text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              Later
            </button>
          </>
        )}
      </div>
    </div>
  );
}
