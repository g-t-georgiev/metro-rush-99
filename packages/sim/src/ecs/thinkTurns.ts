import type { ThinkRate } from '@metro/content';

/**
 * Whether it is somebody's turn to think in step `tick`. `turn` spreads them
 * evenly over the steps. Counted in steps, so every run of a game is the same.
 */
export function thinksNow(rate: Readonly<ThinkRate>, distanceM: number, tick: number, turn: number): boolean {
  return (tick + turn) % everySteps(rate, distanceM) === 0;
}

/** After a thought in step `tick`: how many steps on the next one is due. */
export function stepsToNextTurn(rate: Readonly<ThinkRate>, distanceM: number, tick: number, turn: number): number {
  const every = everySteps(rate, distanceM);
  return every - ((tick + turn) % every);
}

function everySteps(rate: Readonly<ThinkRate>, distanceM: number): number {
  if (distanceM < rate.eachStepM) return 1;
  return distanceM < rate.farM ? rate.midEvery : rate.farEvery;
}
