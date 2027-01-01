import type { ECSWorld } from '@metro/shared';
import type { Vec3 } from '../../engine/math';
import { flatLength } from '../../engine/math';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '../components';

/** A cop on a bridge above, or below one, catches nobody. */
const SAME_LEVEL_M = 2.5;

/** Whether a chasing cop who sees the player is near enough to arrest them, and they are slow enough to be caught. */
export function copBeside(world: ECSWorld, player: Readonly<{ position: Vec3; velocity: Vec3 }>, rule: Readonly<{ rangeM: number; speedMs: number }>): boolean {
  const { position, velocity } = player;
  if (flatLength(velocity.x, velocity.z) >= rule.speedMs) return false;
  return world.query(PoliceBrainComponent, KinematicBodyComponent, ActiveComponent).some((id) => {
    const brain = world.requireComponent(id, PoliceBrainComponent);
    if (!brain.chasing || !brain.seesPlayer || !world.requireComponent(id, ActiveComponent).active) return false;
    const at = world.requireComponent(id, KinematicBodyComponent).body.position;
    return Math.abs(at.y - position.y) < SAME_LEVEL_M && flatLength(at.x - position.x, at.z - position.z) < rule.rangeM;
  });
}
