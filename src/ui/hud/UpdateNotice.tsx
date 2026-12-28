import { useEffect, useSyncExternalStore } from 'react';
import { MESSAGE_TIMES } from '../../game/content/messageTimes';
import { serviceWorkerUpdates } from '../../pwa/registerServiceWorker';

/** "Ready to play offline" after the first install; "new version" with a restart button when an update waits. */
export function UpdateNotice() {
  const notice = useSyncExternalStore(
    (fn) => serviceWorkerUpdates.subscribe(fn),
    () => serviceWorkerUpdates.getNotice(),
    () => 'none' as const,
  );

  useEffect(() => {
    if (notice !== 'offline-ready') return;
    const timer = setTimeout(() => serviceWorkerUpdates.dismiss(), MESSAGE_TIMES.offlineReadySec * 1000);
    return () => clearTimeout(timer);
  }, [notice]);

  if (notice === 'none') return null;
  return (
    <div role="status" className="hud-text text-center text-[1em]">
      <div className="flex items-center justify-center gap-3">
        {notice === 'offline-ready' ? (
          <span>Saved on this device: single player now works offline.</span>
        ) : (
          <>
            <span>A new version of Metro Rush 99 is ready.</span>
            <button
              type="button"
              onClick={() => serviceWorkerUpdates.applyUpdate()}
              className="hud-button rounded-full px-3 py-1 font-semibold"
            >
              Restart
            </button>
            <button
              type="button"
              onClick={() => serviceWorkerUpdates.dismiss()}
              className="hud-button rounded-full px-3 py-1"
            >
              Later
            </button>
          </>
        )}
      </div>
    </div>
  );
}
