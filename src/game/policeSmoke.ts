import type { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, TransformComponent } from '@metro/sim/ecs/components';
import { type Quat, quat, type Vec3, vec3 } from '@metro/sim/engine/math';
import { findVehicleSpec } from '@metro/sim/game/vehicles';
import { RemoteVehicleComponent } from '../ecs/presentationComponents';

/** From this share of its health down a police car smokes, as the player's does. */
const SMOKES_FROM = 0.72;
/** Puffs per step (60 a second): of one just hurt, of one about to break down, and of a wreck. */
const HURT_PUFFS = 0.06;
const WORN_PUFFS = 0.25;
const WRECK_PUFFS = 0.6;
/** Further from the camera than this nobody can tell, m. */
const RANGE_M = 160;

const fwd = vec3.create();

type Puff = (x: number, y: number, z: number, healthRatio: number) => void;

function bonnetPuff(at: Readonly<Vec3>, rotation: Readonly<Quat>, halfLength: number, health: number, puff: Puff): void {
  quat.getForward(fwd, rotation);
  const ahead = halfLength * 0.6;
  puff(at.x + fwd.x * ahead, at.y + 0.3, at.z + fwd.z * ahead, health);
}

/** One step's smoke from the wrecks among the cars of a replay. */
export function replayWreckSmoke(world: ECSWorld, eye: { x: number; z: number }, puff: Puff, random: () => number = Math.random): void {
  for (const id of world.query(RemoteVehicleComponent, TransformComponent)) {
    const { wrecked, outOfBubble, vehicleId } = world.requireComponent(id, RemoteVehicleComponent);
    if (!wrecked || outOfBubble || random() >= WRECK_PUFFS) continue;
    const { position, rotation } = world.requireComponent(id, TransformComponent);
    if (Math.hypot(position.x - eye.x, position.z - eye.z) > RANGE_M) continue;
    bonnetPuff(position, rotation, findVehicleSpec(vehicleId ?? '')?.halfLength ?? 2.2, 0, puff);
  }
}

/** One step's smoke from the bonnets of damaged police cars: a wisp from a hurt one, a dark plume from a wreck. */
export function policeSmoke(
  world: ECSWorld,
  eye: { x: number; z: number },
  puff: Puff,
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
    bonnetPuff(body.position, vehicle.rotation, vehicle.config.halfLength, health, puff);
  }
}
