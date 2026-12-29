import { vec3 } from '../engine/math';
import type { KinematicBodyComponent } from './components';

/** Puts an AI car somewhere, already going at `speedMs`. Whoever does it makes sure that nobody sees it. */
export function putCar(kin: KinematicBodyComponent, at: Readonly<{ x: number; y: number; z: number; headingRad: number }>, speedMs: number): void {
  const { body } = kin;
  vec3.set(body.position, at.x, at.y + (body.rideHeight ?? 0.65), at.z);
  vec3.set(body.velocity, -Math.sin(at.headingRad) * speedMs, 0, -Math.cos(at.headingRad) * speedMs);
  body.headingRad = at.headingRad;
  body.stunTimer = 0;
  kin.reverseSec = 0;
  kin.wedgedSec = 0;
  kin.capturePrev();
}
