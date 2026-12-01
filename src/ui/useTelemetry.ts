import type { TelemetrySnapshot } from '../game/gameWorld';
import { shallowEqual, useGameSelector } from '../hooks';
import { INITIAL_TELEMETRY } from './initialState';

/**
 * Read a slice of the 15 Hz telemetry. Return a primitive or a small object of
 * fields: the component re-renders only when one of those fields changes, not
 * on every telemetry tick.
 */
export function useTelemetry<S>(selector: (t: TelemetrySnapshot) => S): S {
  return useGameSelector('TELEMETRY', selector, selector(INITIAL_TELEMETRY), shallowEqual);
}
