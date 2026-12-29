import type { HelicopterComponent } from '../ecs/components';

/** A new point of the player's way is noted after this many metres. */
const TRAIL_STEP_M = 3;
/** Points older than this are forgotten; longer than a rewind can go back. */
const TRAIL_SEC = 45;
/** How eagerly it closes the distance that is still missing, 1/s. */
const CLOSE_PER_SEC = 1.1;
/** Slower than this it keeps facing the way it does, m/s. */
const TURN_FROM_MS = 3;
/** How fast it turns to where it flies, 1/s. */
const TURN_PER_SEC = 2.5;

export interface FlightNumbers {
  speedMs: number;
  accelMs2: number;
  climbMs: number;
}

/** Notes the way the player drives. After a rewind its clock runs from earlier on, and what came later is forgotten. */
export function noteTrail(h: HelicopterComponent, player: Readonly<{ x: number; y: number; z: number }>): void {
  const { trail } = h;
  while (trail.length > 0 && trail[trail.length - 1].t > h.clockSec) trail.pop();
  while (trail.length > 0 && trail[0].t < h.clockSec - TRAIL_SEC) trail.shift();
  const last = trail[trail.length - 1];
  if (!last || Math.hypot(player.x - last.x, player.z - last.z) >= TRAIL_STEP_M) trail.push({ x: player.x, y: player.y, z: player.z, t: h.clockSec });
}

/** The place on the player's own way that lies `behindM` back from them, or as far back as is known. Over a street there is always room to fly. */
export function trailPoint(h: Readonly<HelicopterComponent>, player: Readonly<{ x: number; y: number; z: number }>, behindM: number): { x: number; y: number; z: number } {
  let left = behindM;
  let at: Readonly<{ x: number; y: number; z: number }> = player;
  for (let i = h.trail.length - 1; i >= 0; i--) {
    const p = h.trail[i];
    const d = Math.hypot(p.x - at.x, p.z - at.z);
    if (d >= left && d > 0) {
      const k = left / d;
      return { x: at.x + (p.x - at.x) * k, y: at.y + (p.y - at.y) * k, z: at.z + (p.z - at.z) * k };
    }
    left -= d;
    at = p;
  }
  return { x: at.x, y: at.y, z: at.z };
}

/** One step towards (x, y, z), which itself moves at (vx, vz): never faster, harder or steeper than it can. */
export function flyTowards(h: HelicopterComponent, x: number, y: number, z: number, vx: number, vz: number, n: Readonly<FlightNumbers>, dt: number): void {
  let wantX = vx + (x - h.x) * CLOSE_PER_SEC;
  let wantZ = vz + (z - h.z) * CLOSE_PER_SEC;
  const fast = Math.hypot(wantX, wantZ);
  if (fast > n.speedMs) {
    wantX *= n.speedMs / fast;
    wantZ *= n.speedMs / fast;
  }
  const dx = wantX - h.vx;
  const dz = wantZ - h.vz;
  const change = Math.hypot(dx, dz);
  const share = change > n.accelMs2 * dt ? (n.accelMs2 * dt) / change : 1;
  h.vx += dx * share;
  h.vz += dz * share;
  h.x += h.vx * dt;
  h.z += h.vz * dt;
  const climb = Math.max(-n.climbMs, Math.min(n.climbMs, (y - h.y) * CLOSE_PER_SEC));
  h.y += climb * dt;
  if (Math.hypot(h.vx, h.vz) > TURN_FROM_MS) {
    const turn = Math.atan2(-h.vx, -h.vz) - h.headingRad;
    h.headingRad += Math.atan2(Math.sin(turn), Math.cos(turn)) * Math.min(1, TURN_PER_SEC * dt);
  }
}
