import { useSyncExternalStore } from 'react';
import { InstallState, installPrompt } from './installPrompt';

/** Whether the game can be installed now, kept current as the browser's offer comes and goes. */
export function useInstallState(): InstallState {
  return useSyncExternalStore(
    (fn) => installPrompt.subscribe(fn),
    () => installPrompt.getState(),
    () => 'unavailable' as const,
  );
}
