import type { CarNetStateDTO, InputFrameDTO, PoseDTO } from '@metro/shared';
import type { DriveInputs } from '../engine/input/types';
import type { PlayerCar } from './playerCar';

/** A car's full state after a step, for the wire: the server's answer, the client's prediction. */
export function saveCarState(car: PlayerCar): CarNetStateDTO {
  const d = car.vehicle.saveDynamics();
  const sink = car.saveState();
  return { ...d, sinkTimer: sink.sinkTimer, sinkAt: [sink.sinkAt.x, sink.sinkAt.y, sink.sinkAt.z] };
}

export function loadCarState(car: PlayerCar, s: CarNetStateDTO): void {
  car.vehicle.loadDynamics(s);
  car.loadState({ sinkTimer: s.sinkTimer, sinkAt: { x: s.sinkAt[0], y: s.sinkAt[1], z: s.sinkAt[2] } });
}

const r5 = (v: number): number => Math.round(v * 1e5) / 1e5;

/** The state rounded for sending: about half the bytes, and well under a millimetre off. */
export function roundCarState(s: CarNetStateDTO): CarNetStateDTO {
  return {
    ...s,
    position: s.position.map(r5) as CarNetStateDTO['position'],
    rotation: s.rotation.map(r5) as CarNetStateDTO['rotation'],
    velocity: s.velocity.map(r5) as CarNetStateDTO['velocity'],
    angularVelocity: s.angularVelocity.map(r5) as CarNetStateDTO['angularVelocity'],
    steer: r5(s.steer),
    suspension: s.suspension.map(r5) as CarNetStateDTO['suspension'],
    health: r5(s.health),
    disabledTimer: r5(s.disabledTimer),
    deformLevels: s.deformLevels.map(r5) as CarNetStateDTO['deformLevels'],
    stoppedSec: r5(s.stoppedSec),
    sinkTimer: r5(s.sinkTimer),
    sinkAt: s.sinkAt.map(r5) as CarNetStateDTO['sinkAt'],
  };
}

/** How far a predicted state is from the server's: metres of position, plus velocity and heading. */
export function carStateError(a: CarNetStateDTO, b: CarNetStateDTO): number {
  const dp = Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1], a.position[2] - b.position[2]);
  const dv = Math.hypot(a.velocity[0] - b.velocity[0], a.velocity[1] - b.velocity[1], a.velocity[2] - b.velocity[2]);
  const dot = Math.abs(
    a.rotation[0] * b.rotation[0] + a.rotation[1] * b.rotation[1] + a.rotation[2] * b.rotation[2] + a.rotation[3] * b.rotation[3],
  );
  const dq = 2 * Math.acos(Math.min(1, dot));
  return Math.max(dp, dv * 0.1, dq * 2, Math.abs(a.health - b.health) * 0.01, Math.abs(a.sinkTimer - b.sinkTimer));
}

const q3 = (v: number): number => Math.round(v * 1000) / 1000;

/** Inputs as they go on the wire. The client drives with these too, so both sides step the same numbers. */
export function quantizeInputs(inputs: DriveInputs): DriveInputs {
  return {
    throttle: q3(Math.max(0, Math.min(1, inputs.throttle))),
    brake: q3(Math.max(0, Math.min(1, inputs.brake))),
    steer: q3(Math.max(-1, Math.min(1, inputs.steer))),
    handbrake: inputs.handbrake,
  };
}

export function frameInputs(f: InputFrameDTO): DriveInputs {
  return { throttle: f.i[0], brake: f.i[1], steer: f.i[2], handbrake: f.i[3] === 1 };
}

export const NEUTRAL_INPUTS: DriveInputs = { throttle: 0, brake: 0, steer: 0, handbrake: false };

export function samePose(a: PoseDTO, b: PoseDTO, toleranceM = 1): boolean {
  const dyaw = Math.atan2(Math.sin(a.yawRad - b.yawRad), Math.cos(a.yawRad - b.yawRad));
  return Math.hypot(a.x - b.x, a.z - b.z) <= toleranceM && Math.abs(a.y - b.y) <= 2 && Math.abs(dyaw) <= 0.05;
}
