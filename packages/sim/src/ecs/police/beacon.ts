import type { PoliceBrainComponent } from '../components';

/** Whether a police car's roof bar flashes: in a chase or at a roadblock, but not on a wreck. */
export function beaconFlashes({ wrecked, chasing, roadblock }: Readonly<Pick<PoliceBrainComponent, 'wrecked' | 'chasing' | 'roadblock'>>): boolean {
  return !wrecked && Boolean(chasing || roadblock);
}
