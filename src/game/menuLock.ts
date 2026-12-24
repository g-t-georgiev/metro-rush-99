import type { MissionKind, MissionProgressSnapshot } from '@metro/sim/game/missions';

/** Why the menu's shortcuts (another car, a repair, fast travel) are off just now. */
export type MenuLock = 'event' | 'chase';

export interface MenuLockState {
  missionKind: MissionKind;
  missionStatus: MissionProgressSnapshot['status'];
  /** On the grid or racing in an online race. */
  onlineRacing: boolean;
  /** Racing a street racer in free roam. */
  streetRacing: boolean;
  /** Police are after the player, or still looking for them. */
  chased: boolean;
}

/** An event counts from its start: waiting on the line, the car can still be changed. */
export function menuLock(s: Readonly<MenuLockState>): MenuLock | null {
  if (s.onlineRacing || s.streetRacing || (s.missionStatus === 'active' && s.missionKind !== 'cruise')) return 'event';
  return s.chased ? 'chase' : null;
}

export const MENU_LOCK_TEXT: Record<MenuLock, string> = {
  event: 'No car change, repair or fast travel during an event. Finish it first.',
  chase: 'No car change, repair or fast travel during a police chase. Lose them first.',
};
