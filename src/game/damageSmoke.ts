import type { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, TransformComponent } from '@metro/sim/ecs/components';
import { type Quat, quat, type Vec3, vec3 } from '@metro/sim/engine/math';
import type { RaycastVehicle } from '@metro/sim/engine/physics';
import { findVehicleSpec } from '@metro/sim/game/vehicles';
import { RemoteVehicleComponent } from '../ecs/presentationComponents';
import type { SmokeWake } from '../engine/smoke';
import { SMOKE_LOOK } from './content/smokeLook';

/** From this share of its health down a police car smokes, as the player's does. */
const SMOKES_FROM = 0.72;
/** Puffs per step (60 a second): of one just hurt, of one about to break down, and of a wreck. */
const HURT_PUFFS = 0.06;
const WORN_PUFFS = 0.25;
const WRECK_PUFFS = 0.6;
/** Further from the camera than this nobody can tell, m. */
const RANGE_M = 160;

const fwd = vec3.create();

/** The player's car smokes below this much health, engine health, or above this much engine heat. */
const PLAYER_HURT = { health: 72, engineHealth: 85, engineHeat: 0.65 };
/** An engine about to boil over smokes dark, however whole the car is. */
const BOILING_HEAT = 0.85;
const BOILING_LOOKS = 0.35;
const PLAYER_PUFFS = 0.45;

/** `wake`: how fast the car was going. */
type Puff = (x: number, y: number, z: number, healthRatio: number, wake?: SmokeWake) => void;

/**
 * How much of a step's smoke to give off, and from where. While time runs back
 * the smoke on screen left the bonnet `ageSec` before what is shown, so it is
 * drawn from where the car was then, and `pace` steps of play go by in one.
 */
export interface SmokeStep {
  pace: number;
  ageSec: number;
}
const FORWARD: SmokeStep = { pace: 1, ageSec: 0 };
/** Time runs back this many times as fast as it ran. */
export const REWIND_PACE = 2.5;
const BACKWARD: SmokeStep = { pace: REWIND_PACE, ageSec: SMOKE_LOOK.damage.lifeSec };

/** How many puffs come of this many on average. */
function puffsOf(average: number, random: () => number): number {
  const whole = Math.floor(average);
  return whole + (random() < average - whole ? 1 : 0);
}

function bonnetPuff(at: Readonly<Vec3>, rotation: Readonly<Quat>, halfLength: number, health: number, puff: Puff, velocity?: Readonly<Vec3>, ageSec = 0): void {
  quat.getForward(fwd, rotation);
  const ahead = halfLength * 0.6;
  puff(at.x + fwd.x * ahead - (velocity?.x ?? 0) * ageSec, at.y + 0.3, at.z + fwd.z * ahead - (velocity?.z ?? 0) * ageSec, health, velocity);
}

/** One step's smoke from the player's bonnet: lighter or darker by how hurt the car is. */
export function playerSmoke(v: RaycastVehicle, puff: Puff, step: SmokeStep = FORWARD, random: () => number = Math.random): void {
  if (v.health >= PLAYER_HURT.health && v.engineHeat <= PLAYER_HURT.engineHeat && v.engineHealth >= PLAYER_HURT.engineHealth) return;
  const whole = Math.min(v.health, v.engineHealth) / v.maxHealth;
  const looks = v.engineHeat > BOILING_HEAT ? Math.min(whole, BOILING_LOOKS) : whole;
  for (let n = puffsOf(PLAYER_PUFFS * step.pace, random); n > 0; n--) bonnetPuff(v.position, v.rotation, v.config.halfLength, looks, puff, v.velocity, step.ageSec);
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
  step: SmokeStep = FORWARD,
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
    for (let n = puffsOf(puffs * step.pace, random); n > 0; n--) bonnetPuff(body.position, vehicle.rotation, vehicle.config.halfLength, health, puff, body.velocity, step.ageSec);
  }
}

/** One step's smoke while time runs back, from every car as hurt as it is in the moment shown. */
export function rewindSmoke(world: ECSWorld, player: RaycastVehicle, eye: { x: number; z: number }, puff: Puff, random: () => number = Math.random): void {
  playerSmoke(player, puff, BACKWARD, random);
  policeSmoke(world, eye, puff, random, BACKWARD);
}
