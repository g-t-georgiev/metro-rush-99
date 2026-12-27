import type { DriveInputs } from '@metro/sim/engine/input/types';

/** Below this the brake pedal would turn into reverse: the handbrake holds the car from here. */
const HOLD_BELOW_MS = 2;

/** What a driver who is looking at the menu does: brake to a stop, straight on, and stay there. */
export function stoppingInputs(forwardSpeedMs: number): DriveInputs {
  const rolling = forwardSpeedMs > HOLD_BELOW_MS;
  return { throttle: 0, brake: rolling ? 1 : 0, steer: 0, handbrake: !rolling, nitro: false };
}
