import { flatLength, type Vec3 } from '../../engine/math';
import type { StaticCollider } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';
import { difficultyLevel } from '../../game/content/difficulty';
import { type Help, helpFor, NO_HELP } from '../../game/help';
import { isSpotVisibleToPlayer } from '../../game/trafficBubble';
import type { PoliceBrainComponent } from '../components';
import type { PoliceState } from './policeState';

/** A player slower than this leaves nobody behind, m/s. */
const DRIVES_MS = 8;

const scratch: StaticCollider[] = [];

/**
 * What a cop's car gets who follows the player from far behind, while the police see them (`helpFor`).
 * Nobody who waits for the player, comes at them from the front or looks for them has any.
 */
export function copHelp(city: CitySim, { step, difficulty, frustum }: Readonly<PoliceState>, { chasing, cutNode, roadblock, wrecked }: Readonly<PoliceBrainComponent>, { x, z }: Readonly<Vec3>): Help {
  if (!step.felt || !chasing || cutNode >= 0 || roadblock || wrecked) return NO_HELP;
  const { position, velocity } = step.player;
  const ms = flatLength(velocity.x, velocity.z);
  if (ms < DRIVES_MS) return NO_HELP;
  const behindM = ((position.x - x) * velocity.x + (position.z - z) * velocity.z) / ms;
  return helpFor(difficultyLevel(difficulty).help.police, behindM, () => isSpotVisibleToPlayer(city, frustum, position.x, position.z, x, z, scratch));
}
