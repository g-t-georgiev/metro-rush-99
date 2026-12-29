import type { SlalomRow } from '@metro/content';
import { MISSION_RULES } from './content/missionRules';

/*
 * A slalom: rows of narrow gates between cones, driven in order. Pure rules,
 * used by the player's mission and by the server when it drives a run again.
 */

type Place = Readonly<{ x: number; z: number }>;

/** A gate between two cones. */
export interface SlalomGate {
  x: number;
  z: number;
  /** Unit direction of travel through it. */
  nx: number;
  nz: number;
  /** From its middle to either cone. */
  halfM: number;
  /** Counts once this many checkpoints have been taken. */
  stops: number;
}

/** The gates of rows written in a level: evenly along each line, in turn right and left of it. `checkpoints` are the mission's, in order. */
export function slalomGates(rows: readonly SlalomRow[], place: (id: string) => Place, checkpoints: readonly string[] = []): SlalomGate[] {
  const { sideM: usualSide, openM: usualOpen } = MISSION_RULES.slalom;
  return rows.flatMap(({ from, to, gates, sideM = usualSide, openM = usualOpen, after }) => {
    const stops = after === undefined ? 0 : checkpoints.indexOf(after) + 1;
    const [a, b] = [place(from), place(to)];
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const len = Math.max(1e-6, Math.hypot(dx, dz));
    const [nx, nz] = [dx / len, dz / len];
    return Array.from({ length: gates }, (_, i): SlalomGate => {
      const along = i / (gates - 1);
      const right = i % 2 === 0 ? sideM : -sideM;
      return { x: a.x + dx * along - nz * right, z: a.z + dz * along + nx * right, nx, nz, halfM: openM / 2, stops };
    });
  });
}

/** Where the cones stand. One gate driven both ways has only two. */
export function slalomCones(gates: readonly SlalomGate[]): { x: number; z: number; yawRad: number }[] {
  const out: { x: number; z: number; yawRad: number }[] = [];
  for (const g of gates) {
    for (const side of [-1, 1]) {
      const [x, z] = [g.x - g.nz * g.halfM * side, g.z + g.nx * g.halfM * side];
      if (!out.some((c) => Math.hypot(c.x - x, c.z - z) < 0.5)) out.push({ x, z, yawRad: 0 });
    }
  }
  return out;
}

/**
 * Drives from (ax, az) to (bx, bz) with `next` the gate to pass now. A gate is
 * settled when a car comes past its line the right way, between the cones or
 * beside them; whoever comes past a later one has missed those before it. Rows
 * that count only after a checkpoint are not there until `stops`, the number of
 * checkpoints taken, says so: backing up on the way out is not the way back.
 */
export function advanceSlalom(gates: readonly SlalomGate[], next: number, stops: number, ax: number, az: number, bx: number, bz: number): { next: number; missed: number } {
  let missed = 0;
  for (let i = next; i < gates.length; i++) {
    const g = gates[i];
    if (g.stops > stops) break;
    const before = (ax - g.x) * g.nx + (az - g.z) * g.nz;
    const after = (bx - g.x) * g.nx + (bz - g.z) * g.nz;
    if (before >= 0 || after < 0) continue;
    const t = before / (before - after);
    const off = Math.abs((ax + (bx - ax) * t - g.x) * -g.nz + (az + (bz - az) * t - g.z) * g.nx);
    if (off > MISSION_RULES.slalom.streetM) continue;
    missed += i - next + (off > g.halfM ? 1 : 0);
    next = i + 1;
  }
  return { next, missed };
}
