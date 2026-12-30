import type { WsConnectionState } from '../network/RealtimeClient';

/** What the Online page says while there is no room to be in, or null. */
export function offlineWords(state: WsConnectionState): { state: string; why: string } | null {
  if (state === 'offline') {
    return { state: 'not available', why: 'This version of the game has no online server. Everything you play alone works.' };
  }
  if (state === 'disconnected') {
    return {
      state: 'no connection',
      why: "Can't reach the game server. Everything you play alone works, and the game connects again by itself.",
    };
  }
  return null;
}

/** What stands in place of a leaderboard that can't be had. */
export function noBoardWords(hasServer: boolean): string {
  return hasServer
    ? "Can't reach the leaderboard now. A time you set is kept and sent once you're back online."
    : 'This version of the game has no leaderboard.';
}
