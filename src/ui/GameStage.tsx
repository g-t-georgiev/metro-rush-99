import { type ReactNode, useEffect } from 'react';
import { runsInstalled } from '../pwa/installPrompt';
import { browserLockHost, lockLandscape } from './landscapeLock';
import { PHONE_MAX_SIDE_PX, useStage } from './stage';

export const isPhone = (): boolean => window.matchMedia?.('(pointer: coarse)').matches && Math.min(window.screen.width, window.screen.height) < PHONE_MAX_SIDE_PX;

/**
 * The box the whole game sits in (`stage.ts`), turned on a phone held upright.
 * Sizes inside it are asked of the stage, not the window: `cqw`/`cqh` for
 * `vw`/`vh`, and the `stage-sm:`, `stage-md:`, `stage-lg:` and `stage-wide:`
 * variants for `sm:`, `md:`, `lg:` and `landscape:`.
 */
export function GameStage({ children }: { children: ReactNode }) {
  const { turned } = useStage();

  // The first tap also asks Android to hold the screen in landscape. Once: leaving full screen is the player's choice.
  useEffect(() => {
    if (!isPhone()) return;
    const onTap = () => void lockLandscape(browserLockHost(runsInstalled(window as unknown as Parameters<typeof runsInstalled>[0])));
    window.addEventListener('click', onTap, { once: true });
    return () => window.removeEventListener('click', onTap);
  }, []);

  return <div className={`game-stage ${turned ? 'game-stage-turned' : ''}`}>{children}</div>;
}
