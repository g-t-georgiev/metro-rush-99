import { Quat, quat, Vec3, vec3 } from '@metro/sim/engine/math';

/*
 * Other players' cars are drawn a little in the past, between two states
 * already received, rather than guessed ahead from the newest one: they then
 * move as smoothly as they drove, whatever the jitter, at the price of a
 * tenth of a second or so of delay. Times are the sender's clock (the
 * server's world time, or its receive time when cars are client-run).
 */

/** Drawn this far behind the newest state at least: two server states (20 Hz) plus a little. */
export const BASE_INTERP_DELAY_S = 0.11;
export const MAX_INTERP_DELAY_S = 0.35;
/** Past the newest state, a car carries on along its velocity this long, then stops. */
export const MAX_EXTRAPOLATE_S = 0.25;
const MAX_SAMPLES = 32;

export interface PoseSample {
  /** Sender's clock, seconds. */
  t: number;
  position: Vec3;
  rotation: Quat;
  velocity: Vec3;
}

/** One remote car's recent states, in time order. */
export class SnapshotBuffer {
  private samples: PoseSample[] = [];

  /** `maxSamples`: the newest kept; a ghost's whole track is one buffer. */
  constructor(private readonly maxSamples = MAX_SAMPLES) {}

  public get size(): number {
    return this.samples.length;
  }

  public push(s: PoseSample): void {
    const list = this.samples;
    // Usually the newest; a late one (reordered on the way) slots in, a duplicate replaces.
    let at = list.length;
    while (at > 0 && list[at - 1].t > s.t) at--;
    if (at > 0 && list[at - 1].t === s.t) list[at - 1] = s;
    else list.splice(at, 0, s);
    if (list.length > this.maxSamples) list.splice(0, list.length - this.maxSamples);
  }

  /** Forget everything (the car was teleported far, or its clock jumped). */
  public clear(): void {
    this.samples = [];
  }

  /** The pose at time `t`: between the states around it, else held or carried on from the nearest. False when empty. */
  public sample(t: number, outPos: Vec3, outRot: Quat): boolean {
    const list = this.samples;
    if (list.length === 0) return false;
    const first = list[0];
    if (t <= first.t) {
      vec3.copy(outPos, first.position);
      quat.copy(outRot, first.rotation);
      return true;
    }
    const last = list[list.length - 1];
    if (t >= last.t) {
      const ahead = Math.min(t - last.t, MAX_EXTRAPOLATE_S);
      vec3.addScaled(outPos, last.position, last.velocity, ahead);
      quat.copy(outRot, last.rotation);
      return true;
    }
    let i = list.length - 2;
    while (i > 0 && list[i].t > t) i--;
    const a = list[i];
    const b = list[i + 1];
    const span = b.t - a.t;
    const u = (t - a.t) / span;
    // Cubic Hermite on the two positions and velocities: the path curves as the car did.
    const u2 = u * u;
    const u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = (u3 - 2 * u2 + u) * span;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = (u3 - u2) * span;
    // Far apart (a reset, a teleport): no curve through the city, just a jump at the midpoint.
    if (vec3.distance(a.position, b.position) > Math.max(8, 2 * 110 * span)) {
      const src = u < 0.5 ? a : b;
      vec3.copy(outPos, src.position);
      quat.copy(outRot, src.rotation);
      return true;
    }
    outPos.x = h00 * a.position.x + h10 * a.velocity.x + h01 * b.position.x + h11 * b.velocity.x;
    outPos.y = h00 * a.position.y + h10 * a.velocity.y + h01 * b.position.y + h11 * b.velocity.y;
    outPos.z = h00 * a.position.z + h10 * a.velocity.z + h01 * b.position.z + h11 * b.velocity.z;
    quat.slerp(outRot, a.rotation, b.rotation, u);
    return true;
  }
}

/**
 * Maps local time onto a sender's clock and picks how far behind it to draw:
 * the offset follows the arrival times smoothly, and the delay grows with
 * their jitter so the time drawn nearly always has a state on each side.
 */
export class PlaybackClock {
  private offset = 0;
  private jitter = 0;
  private started = false;

  /** A state stamped `senderT` arrived at local time `localT` (both seconds). */
  public observe(senderT: number, localT: number): void {
    const est = senderT - localT;
    if (!this.started || Math.abs(est - this.offset) > 1) {
      // First state, or the sender's clock jumped (reconnect, other transport): start over.
      this.offset = est;
      this.jitter = 0;
      this.started = true;
      return;
    }
    const dev = est - this.offset;
    this.offset += dev * 0.05;
    this.jitter += (Math.abs(dev) - this.jitter) * 0.1;
  }

  public get delay(): number {
    return Math.min(MAX_INTERP_DELAY_S, BASE_INTERP_DELAY_S + 2.5 * this.jitter);
  }

  /** The sender's time to draw at local time `localT`. */
  public renderTime(localT: number): number {
    return localT + this.offset - this.delay;
  }
}
