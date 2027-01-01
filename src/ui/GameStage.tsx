import { type ReactNode, useEffect } from 'react';
import { isHandheld } from '../config/device';
import { runsInstalled } from '../pwa/installPrompt';
import { browserLockHost, lockLandscape } from './landscapeLock';
import { useStage } from './stage';

/**
 * The box the whole game sits in (`stage.ts`), turned on a phone or tablet held upright.
 * Sizes inside it are asked of the stage, not the window: `cqw`/`cqh` for
 * `vw`/`vh`, and the `stage-sm:`, `stage-md:`, `stage-lg:` and `stage-wide:`
 * variants for `sm:`, `md:`, `lg:` and `landscape:`.
 */
export function GameStage({ children }: { children: ReactNode }) {
  const { turned } = useStage();

  // The first tap also asks Android to hold the screen in landscape. Once: leaving full screen is the player's choice.
  useEffect(() => {
    if (!isHandheld()) return;
    const onTap = () => void lockLandscape(browserLockHost(runsInstalled(window as unknown as Parameters<typeof runsInstalled>[0])));
    window.addEventListener('click', onTap, { once: true });
    return () => window.removeEventListener('click', onTap);
  }, []);

  return <div className={`game-stage ${turned ? 'game-stage-turned' : ''}`}>{children}</div>;
}
