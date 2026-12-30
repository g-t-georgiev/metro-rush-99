/** Tablets have room for the game either way up; anything narrower than this is a phone. */
export const PHONE_MAX_SIDE_PX = 600;

/** By touch and the size of the screen, never by what the browser calls itself. */
export const isPhone = (): boolean =>
  typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches ?? false) && Math.min(window.screen.width, window.screen.height) < PHONE_MAX_SIDE_PX;
