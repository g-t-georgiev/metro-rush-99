import type { SignalHead } from '@metro/sim/game/cityBake';
import { DECK_THICKNESS_M } from '@metro/sim/game/deckWalls';
import type { RaisedRoadIndex } from './raisedRoads';

/** Top of a traffic light's mast arm, and how far it reaches over the road (the mesh in `cityBuilder.ts`). */
export const SIGNAL_MAST_TOP_M = 6.15;
export const SIGNAL_ARM_M = 4.1;
/** Kept free between the mast and a road over it. */
const GAP_M = 0.1;

/** How tall a traffic light is drawn, 1 for full height: shorter where a raised road passes low over its post or arm. */
export function signalMastScale(h: Pick<SignalHead, 'x' | 'z' | 'yawRad' | 'left'>, raised: RaisedRoadIndex): number {
  const yaw = h.yawRad ?? 0;
  const side = h.left ? -1 : 1;
  let scale = 1;
  for (let reach = 0; reach <= SIGNAL_ARM_M + 0.5; reach += 0.5) {
    // A ramp that starts beside the post is a road it stands at, not one over it.
    const y = raised.lowestOver(h.x - Math.cos(yaw) * reach * side, h.z + Math.sin(yaw) * reach * side, 0.25, SIGNAL_MAST_TOP_M * 0.6);
    if (y !== null) scale = Math.min(scale, (y - DECK_THICKNESS_M - GAP_M) / SIGNAL_MAST_TOP_M);
  }
  return scale;
}
