import type { ECSWorld, EntityId } from '@metro/shared';
import { vec3 } from '../../engine/math';
import type { CitySim } from '../../game/citySim';
import { nearestRoadNode } from '../../game/roadRoute';
import { KinematicBodyComponent, RouteFollowerComponent } from '../components';

/** Two rows of cops behind a start line: how far to either side of its middle, how far back the first pair is, and the next ones, m. */
const SIDE_M = 3.6;
const BACK_M = 16;
const ROW_M = 8;

/** Parks the cops of an escape behind its start line. */
export function parkBehindStart(world: ECSWorld, city: CitySim, cops: readonly EntityId[], spawn: Readonly<{ x: number; z: number; yawRad: number }>): void {
  const fwdX = -Math.sin(spawn.yawRad);
  const fwdZ = -Math.cos(spawn.yawRad);
  const rightX = Math.cos(spawn.yawRad);
  const rightZ = -Math.sin(spawn.yawRad);
  cops.forEach((id, i) => {
    const { body } = world.requireComponent(id, KinematicBodyComponent);
    const side = (i % 2 === 0 ? -1 : 1) * SIDE_M;
    const back = BACK_M + Math.floor(i / 2) * ROW_M;
    body.stunTimer = 0;
    vec3.set(body.velocity, 0, 0, 0);
    vec3.set(body.position, spawn.x + rightX * side - fwdX * back, body.rideHeight ?? 0.65, spawn.z + rightZ * side - fwdZ * back);
    body.headingRad = spawn.yawRad;
    // Patrol picks up from the nearest junction once the chase is over.
    const route = world.requireComponent(id, RouteFollowerComponent);
    const node = nearestRoadNode(city.roadGraph, body.position.x, body.position.z);
    if (node < 0) return;
    route.currentNodeId = node;
    route.targetNodeId = node;
    route.nextNodeId = -1;
  });
}
