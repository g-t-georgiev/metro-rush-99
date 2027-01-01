import type { RaycastVehicle } from '../engine/physics';

/** A gate that repairs the car and fills its nitro. */
export interface PitGate {
  x: number;
  z: number;
  yawRad: number;
  radius: number;
}

/** The pit gate (x, z) is in, by its number; -1 for none. */
export function pitAt(pits: readonly PitGate[] | undefined, x: number, z: number): number {
  return pits?.findIndex((p) => Math.hypot(x - p.x, z - p.z) <= p.radius) ?? -1;
}

/** What driving through one does: the car goes on at the speed it has. */
export function servePit(vehicle: RaycastVehicle): void {
  vehicle.repairAll();
}
