import type { ECSWorld, EntityId } from '@metro/shared';
import { ActiveComponent, PedestrianBrainComponent } from './components';

/** Whether they are out on the street, and not one too many for the time of day. */
export function isAbout(world: ECSWorld, id: EntityId): boolean {
  return world.getComponent(id, ActiveComponent)?.active !== false;
}

/** Whether anyone on foot is within `withinM` of (x, z). */
export function walkerNear(world: ECSWorld, x: number, z: number, withinM: number): boolean {
  for (const id of world.query(PedestrianBrainComponent)) {
    const { position } = world.requireComponent(id, PedestrianBrainComponent);
    if (Math.abs(position.x - x) < withinM && Math.abs(position.z - z) < withinM && isAbout(world, id)) return true;
  }
  return false;
}
