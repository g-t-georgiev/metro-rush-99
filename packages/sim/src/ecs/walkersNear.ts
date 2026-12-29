import type { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PedestrianBrainComponent } from './components';

/** Whether anyone on foot is within `withinM` of (x, z). */
export function walkerNear(world: ECSWorld, x: number, z: number, withinM: number): boolean {
  for (const id of world.query(PedestrianBrainComponent, KinematicBodyComponent)) {
    const { position } = world.requireComponent(id, KinematicBodyComponent).body;
    if (Math.abs(position.x - x) < withinM && Math.abs(position.z - z) < withinM && world.getComponent(id, ActiveComponent)?.active !== false) return true;
  }
  return false;
}
