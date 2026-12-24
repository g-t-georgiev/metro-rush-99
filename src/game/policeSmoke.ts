import type { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { quat, vec3 } from '@metro/sim/engine/math';

/** From this share of its health down a police car smokes, as the player's does. */
const SMOKES_FROM = 0.72;
/** Puffs per step (60 a second): of one just hurt, of one about to break down, and of a wreck. */
const HURT_PUFFS = 0.06;
const WORN_PUFFS = 0.25;
const WRECK_PUFFS = 0.6;
/** Further from the camera than this nobody can tell, m. */
const RANGE_M = 160;

const fwd = vec3.create();

/** One step's smoke from the bonnets of damaged police cars: a wisp from a hurt one, a dark plume from a wreck. */
export function policeSmoke(
  world: ECSWorld,
  eye: { x: number; z: number },
  puff: (x: number, y: number, z: number, healthRatio: number) => void,
  random: () => number = Math.random,
): void {
  const cops = world.query(PoliceBrainComponent, KinematicBodyComponent);
  for (let i = 0; i < cops.length; i++) {
    const id = cops[i];
    const { vehicle, body } = world.requireComponent(id, KinematicBodyComponent);
    if (!vehicle || world.getComponent(id, ActiveComponent)?.active === false) continue;
    if (Math.hypot(body.position.x - eye.x, body.position.z - eye.z) > RANGE_M) continue;
    const { wrecked } = world.requireComponent(id, PoliceBrainComponent);
    const health = wrecked ? 0 : vehicle.health / vehicle.maxHealth;
    if (health >= SMOKES_FROM) continue;
    const puffs = wrecked ? WRECK_PUFFS : HURT_PUFFS + (WORN_PUFFS - HURT_PUFFS) * (1 - health / SMOKES_FROM);
    if (random() >= puffs) continue;
    quat.getForward(fwd, vehicle.rotation);
    const ahead = vehicle.config.halfLength * 0.6;
    puff(body.position.x + fwd.x * ahead, body.position.y + 0.3, body.position.z + fwd.z * ahead, health);
  }
}
