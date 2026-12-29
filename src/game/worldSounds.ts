import { ECSWorld } from '@metro/shared';
import { ActiveComponent, HelicopterComponent, KinematicBodyComponent, ParkedCarComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { EngineSoundComponent, RemoteVehicleComponent } from '../ecs/presentationComponents';
import { SoundCue, SoundEmitter } from '../engine/audio';
import { clamp } from '@metro/sim/engine/math';
import { findVehicleSpec } from '@metro/sim/game/vehicles';

/** AI and remote engines are heard within this many metres... */
export const ENGINE_HEARING_M = 48;
/** ...and only this many at once, nearest first. */
export const MAX_ENGINES = 4;
/** Sirens carry further. */
export const SIREN_HEARING_M = 260;
export const MAX_SIRENS = 2;
/** Siren wail speed, rad/s of game time. */
const SIREN_WAIL_RATE = 5.2;
/** Other cars' engines play quieter than the player's own. */
const AI_ENGINE_GAIN = 0.6;
const ENGINE_SPATIAL = { refDistance: 5, rolloff: 1.3 };
/** The helicopter's rotor, a sound of its own; it carries far. */
const ROTOR_SOUND = 'rotor.police';
const ROTOR_SPATIAL = { refDistance: 45, rolloff: 1.4 };
const SIREN_SPATIAL = { refDistance: 22, rolloff: 1 };
/** Rough rev of a car seen from outside: climbs through each "gear" of this many m/s. */
const GEAR_SPAN_MS = 11;

/** A believable rev (0..1) for a car going `speedMs`, with gear changes. */
export function outsideRpm(speedMs: number): number {
  const s = Math.abs(speedMs);
  if (s < 0.5) return 0.14;
  const gear = Math.min(4, Math.floor(s / GEAR_SPAN_MS));
  const inGear = gear === 4 ? clamp((s - 4 * GEAR_SPAN_MS) / 25, 0, 1) : (s % GEAR_SPAN_MS) / GEAR_SPAN_MS;
  return clamp(0.22 + inGear * 0.55 + gear * 0.03, 0, 1);
}

interface Candidate {
  d2: number;
  emitter: SoundEmitter;
}

/**
 * This step's sounds out in the world, around the listener (roadmap 4.5):
 * the nearest AI and remote cars' engines, and the nearest chasing police
 * cars' sirens, and the police helicopter. Ghosts are silent. Pure over the ECS world, so it is tested
 * without audio.
 */
export function collectWorldSounds(world: ECSWorld, lx: number, ly: number, lz: number, elapsedTime: number): SoundEmitter[] {
  const engines: Candidate[] = [];
  const sirens: Candidate[] = [];
  const engineR2 = ENGINE_HEARING_M * ENGINE_HEARING_M;
  const sirenR2 = SIREN_HEARING_M * SIREN_HEARING_M;

  const cars = world.query(EngineSoundComponent, KinematicBodyComponent);
  for (let i = 0; i < cars.length; i++) {
    const id = cars[i];
    if (world.getComponent(id, ActiveComponent)?.active === false || world.getComponent(id, ParkedCarComponent)?.parked) continue;
    const kin = world.requireComponent(id, KinematicBodyComponent);
    const p = kin.body.position;
    const d2 = (p.x - lx) ** 2 + (p.y - ly) ** 2 + (p.z - lz) ** 2;
    const police = world.getComponent(id, PoliceBrainComponent);
    if (police?.chasing && d2 <= sirenR2) {
      sirens.push({
        d2,
        emitter: {
          key: `siren:${id}`,
          sound: SoundCue.Siren,
          x: p.x,
          y: p.y + 1.6,
          z: p.z,
          // Each car wails on its own phase, so two sirens don't sound as one.
          params: { wail: Math.sin(elapsedTime * SIREN_WAIL_RATE + id * 1.7), level: 1 },
          gain: 1.4,
          spatial: SIREN_SPATIAL,
        },
      });
    }
    if (d2 > engineR2 || police?.wrecked) continue;
    const speed = kin.vehicle ? kin.vehicle.forwardSpeedMs : 0;
    engines.push({
      d2,
      emitter: {
        key: `engine:${id}`,
        sound: world.requireComponent(id, EngineSoundComponent).sound,
        x: p.x,
        y: p.y + 0.6,
        z: p.z,
        params: { rpm: outsideRpm(speed), throttle: Math.abs(speed) > 1 ? 0.35 : 0 },
        gain: AI_ENGINE_GAIN,
        spatial: ENGINE_SPATIAL,
      },
    });
  }

  const remotes = world.query(RemoteVehicleComponent);
  for (let i = 0; i < remotes.length; i++) {
    const remote = world.requireComponent(remotes[i], RemoteVehicleComponent);
    if (remote.ghost || remote.outOfBubble || remote.ghostAlpha <= 0.03) continue;
    const m = remote.bodyNode.worldMatrix;
    const d2 = (m[12] - lx) ** 2 + (m[13] - ly) ** 2 + (m[14] - lz) ** 2;
    if (d2 > engineR2) continue;
    const speed = remote.speedKmh / 3.6;
    engines.push({
      d2,
      emitter: {
        key: `remote:${remote.peerId}`,
        sound: (remote.vehicleId && findVehicleSpec(remote.vehicleId)?.engineSound) || SoundCue.Engine,
        x: m[12],
        y: m[13] + 0.6,
        z: m[14],
        params: { rpm: outsideRpm(speed), throttle: speed > 1 ? 0.5 : 0 },
        gain: 0.8,
        spatial: ENGINE_SPATIAL,
      },
    });
  }

  const rotors: SoundEmitter[] = [];
  for (const id of world.query(HelicopterComponent, ActiveComponent)) {
    const { x, y, z } = world.requireComponent(id, HelicopterComponent);
    if (world.requireComponent(id, ActiveComponent).active) rotors.push({ key: `rotor:${id}`, sound: ROTOR_SOUND, x, y, z, spatial: ROTOR_SPATIAL });
  }

  const nearest = (list: Candidate[], n: number) =>
    list
      .sort((a, b) => a.d2 - b.d2)
      .slice(0, n)
      .map((c) => c.emitter);
  return [...nearest(engines, MAX_ENGINES), ...nearest(sirens, MAX_SIRENS), ...rotors];
}

/** How driven the radio plays: a chase is 1, otherwise it rises with speed up to 0.55. */
export function musicIntensity(policeChasing: boolean, speedMs: number): number {
  return policeChasing ? 1 : clamp(Math.abs(speedMs) / 50, 0, 0.55);
}
