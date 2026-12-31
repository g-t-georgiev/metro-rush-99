/** A touch screen narrower than this is a phone, others are tablets. */
const PHONE_MAX_SIDE_PX = 600;

/** A phone or a tablet, by touch being the main way in, never by what the browser calls itself. No touch laptop: its main pointer is the mouse. */
export const isHandheld = (): boolean => typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches ?? false);

export const isPhone = (): boolean => isHandheld() && Math.min(window.screen.width, window.screen.height) < PHONE_MAX_SIDE_PX;
