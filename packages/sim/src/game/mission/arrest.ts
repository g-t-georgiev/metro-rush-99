import type { ArrestResult } from '@metro/content';
import type { MissionManager } from '../missions';
import { limitOf } from './blocks';

/** The arrest meter: it fills while a cop has the player, and empties as fast once they are clear. Seconds. */
export const arrestMeter = (sec: number, caught: boolean, dt: number): number => Math.max(0, sec + (caught ? dt : -dt));

/** What being caught leads to now, or null while nobody is arrested: the event's own rule, or free roam's. */
export function arrestResult(missions: Pick<MissionManager, 'eventRunning' | 'getCurrentMission'>, inFreeRoam: boolean): ArrestResult | null {
  if (missions.eventRunning) return limitOf(missions.getCurrentMission(), 'arrest')?.result ?? null;
  return inFreeRoam ? 'restart-nearby' : null;
}
