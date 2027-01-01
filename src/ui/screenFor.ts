import type { HostState } from '../game/events/gameEvents';

/**
 * What the player looks at: the HUD over the road only while a world runs. From the page's first picture on, and while
 * a city is built, the loading screen; without a world that could be built, or without the graphics card, what is wrong.
 */
export function screenFor(status: HostState['status']): 'hud' | 'loading' | 'problem' {
  switch (status) {
    case 'running':
      return 'hud';
    case 'detached':
    case 'loading':
      return 'loading';
    case 'error':
    case 'context-lost':
      return 'problem';
  }
}
