import type { ECSWorld } from '@metro/shared';
import { TransformComponent } from '@metro/sim/ecs/components';
import { quat, vec3 } from '@metro/sim/engine/math';
import type { SlipCar } from '@metro/sim/game/slipstream';
import { findVehicleSpec } from '@metro/sim/game/vehicles';
import { RemoteVehicleComponent } from '../ecs/presentationComponents';

const HALF_LENGTH_M = 2.2;
const HALF_WIDTH_M = 0.95;
const fwd = vec3.create();

/** The other players' cars, as somebody could sit in their slipstream. Ghosts leave none. */
export function remoteLeads(world: ECSWorld): SlipCar[] {
  const out: SlipCar[] = [];
  for (const id of world.query(RemoteVehicleComponent, TransformComponent)) {
    const { ghost, remoteGhosted, outOfBubble, vehicleId, speedKmh } = world.requireComponent(id, RemoteVehicleComponent);
    if (ghost || remoteGhosted || outOfBubble) continue;
    const { position, rotation } = world.requireComponent(id, TransformComponent);
    quat.getForward(fwd, rotation);
    const spec = findVehicleSpec(vehicleId ?? '');
    const speed = speedKmh / 3.6;
    out.push({
      x: position.x, y: position.y, z: position.z,
      vx: fwd.x * speed, vz: fwd.z * speed,
      headingRad: Math.atan2(-fwd.x, -fwd.z),
      halfLength: spec?.halfLength ?? HALF_LENGTH_M,
      halfWidth: spec?.halfWidth ?? HALF_WIDTH_M,
    });
  }
  return out;
}
