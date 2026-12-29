import { clamp, quat, Quat } from '../engine/math';

const TWO_PI = Math.PI * 2;
const INV_SQRT2 = Math.SQRT1_2;

// Shared scratch buffer for allocation-free IEEE-754 float32 <-> float16 bit conversion.
const f16ScratchBuf = new ArrayBuffer(4);
const f16View = new DataView(f16ScratchBuf);

/**
 * Encodes a JS number into an IEEE-754 16-bit half-float (`uint16`).
 * Clamps finite magnitudes above 65504 to max normal half-float so velocity
 * streams never turn into Infinity.
 */
export function encodeFloat16(value: number): number {
  if (!Number.isFinite(value)) {
    return Number.isNaN(value) ? 0x7e00 : value < 0 ? 0xfbff : 0x7bff;
  }
  const clamped = clamp(value, -65504, 65504);
  f16View.setFloat32(0, clamped, true);
  const bits = f16View.getUint32(0, true);
  const sign = (bits >>> 16) & 0x8000;
  let exp = ((bits >>> 23) & 0xff) - 127 + 15;
  let mant = bits & 0x7fffff;

  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = (mant | 0x800000) >>> (1 - exp);
    if ((mant & 0x1000) !== 0) mant += 0x2000;
    return sign | (mant >>> 13);
  }
  if (exp >= 31) {
    return sign | 0x7bff;
  }
  // Round-to-nearest-even in mantissa bit 12->13.
  if ((mant & 0x1000) !== 0 && ((mant & 0x2fff) !== 0x1000 || (mant & 0x2000) !== 0)) {
    mant += 0x2000;
    if ((mant & 0x800000) !== 0) {
      mant = 0;
      exp += 1;
      if (exp >= 31) return sign | 0x7bff;
    }
  }
  return sign | (exp << 10) | (mant >>> 13);
}

/**
 * Decodes an IEEE-754 16-bit half-float (`uint16`) back to a JS number.
 */
export function decodeFloat16(half: number): number {
  const h = half & 0xffff;
  const sign = (h & 0x8000) !== 0 ? -1 : 1;
  const exp = (h >>> 10) & 0x1f;
  const mant = h & 0x3ff;

  if (exp === 0) {
    if (mant === 0) return sign < 0 ? -0 : 0;
    return sign * (mant / 1024) * 2 ** -14;
  }
  if (exp === 31) {
    return mant === 0 ? sign * Infinity : NaN;
  }
  return sign * (1 + mant / 1024) * 2 ** (exp - 15);
}

/**
 * Compresses a unit quaternion into 32 bits using smallest-three encoding:
 * - bits 30..31: index of largest-magnitude component (omitted, forced >= 0)
 * - bits 20..29, 10..19, 0..9: remaining 3 components quantized into 10 bits over [-1/sqrt(2), +1/sqrt(2)].
 */
export function packSmallestThreeQuat(qx: number, qy: number, qz: number, qw: number): number {
  const norm = Math.hypot(qx, qy, qz, qw) || 1;
  let x = qx / norm;
  let y = qy / norm;
  let z = qz / norm;
  let w = qw / norm;

  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  const aw = Math.abs(w);

  let maxIdx = 3;
  let maxVal = w;
  let maxAbs = aw;
  if (ax > maxAbs) {
    maxIdx = 0;
    maxVal = x;
    maxAbs = ax;
  }
  if (ay > maxAbs) {
    maxIdx = 1;
    maxVal = y;
    maxAbs = ay;
  }
  if (az > maxAbs) {
    maxIdx = 2;
    maxVal = z;
  }

  if (maxVal < 0) {
    x = -x;
    y = -y;
    z = -z;
    w = -w;
  }

  let a = 0;
  let b = 0;
  let c = 0;
  if (maxIdx === 0) {
    a = y;
    b = z;
    c = w;
  } else if (maxIdx === 1) {
    a = x;
    b = z;
    c = w;
  } else if (maxIdx === 2) {
    a = x;
    b = y;
    c = w;
  } else {
    a = x;
    b = y;
    c = z;
  }

  const qa = clamp(Math.round(((a / INV_SQRT2) * 0.5 + 0.5) * 1023), 0, 1023);
  const qb = clamp(Math.round(((b / INV_SQRT2) * 0.5 + 0.5) * 1023), 0, 1023);
  const qc = clamp(Math.round(((c / INV_SQRT2) * 0.5 + 0.5) * 1023), 0, 1023);

  return (((maxIdx & 3) << 30) | (qa << 20) | (qb << 10) | qc) >>> 0;
}

/**
 * Unpacks a 32-bit smallest-three quaternion into `out` (allocation-free).
 */
export function unpackSmallestThreeQuat(packed: number, out: Quat = quat.identity()): Quat {
  const maxIdx = (packed >>> 30) & 3;
  const qa = (packed >>> 20) & 1023;
  const qb = (packed >>> 10) & 1023;
  const qc = packed & 1023;

  const a = ((qa / 1023) * 2 - 1) * INV_SQRT2;
  const b = ((qb / 1023) * 2 - 1) * INV_SQRT2;
  const c = ((qc / 1023) * 2 - 1) * INV_SQRT2;
  const missing = Math.sqrt(Math.max(0, 1 - (a * a + b * b + c * c)));

  if (maxIdx === 0) {
    out.x = missing;
    out.y = a;
    out.z = b;
    out.w = c;
  } else if (maxIdx === 1) {
    out.x = a;
    out.y = missing;
    out.z = b;
    out.w = c;
  } else if (maxIdx === 2) {
    out.x = a;
    out.y = b;
    out.z = missing;
    out.w = c;
  } else {
    out.x = a;
    out.y = b;
    out.z = c;
    out.w = missing;
  }
  return quat.normalize(out, out);
}

/** Quantizes a signed angle (e.g. steering) in [-maxAbsRad, +maxAbsRad] to 8 bits. */
export function packUint8SignedAngle(rad: number, maxAbsRad = 1.2): number {
  const norm = clamp(rad / maxAbsRad, -1, 1);
  return clamp(Math.round((norm * 0.5 + 0.5) * 255), 0, 255);
}

/** Unpacks an 8-bit signed angle in [-maxAbsRad, +maxAbsRad]. */
export function unpackUint8SignedAngle(byte: number, maxAbsRad = 1.2): number {
  return (((byte & 255) / 255) * 2 - 1) * maxAbsRad;
}

/** Quantizes a wrapped rotation angle (e.g. wheel spin) into 8 bits over [0, 2*PI). */
export function packUint8WrappedAngle(rad: number): number {
  const wrapped = ((rad % TWO_PI) + TWO_PI) % TWO_PI;
  return Math.round((wrapped / TWO_PI) * 256) & 255;
}

/** Unpacks an 8-bit wrapped rotation angle [0, 2*PI). */
export function unpackUint8WrappedAngle(byte: number): number {
  return ((byte & 255) / 256) * TWO_PI;
}

/** Quantizes a 0..1 unit scalar (e.g. suspension compression) into 8 bits. */
export function packUint8Unit(unit: number): number {
  return clamp(Math.round(unit * 255), 0, 255);
}

/** Unpacks an 8-bit 0..1 scalar. */
export function unpackUint8Unit(byte: number): number {
  return (byte & 255) / 255;
}

/** Quantizes 4 corner deform ratios (0..1) into 2 bits each inside 1 byte. */
export function packDeformByte(deform: readonly [number, number, number, number]): number {
  const d0 = clamp(Math.round(deform[0] * 3), 0, 3);
  const d1 = clamp(Math.round(deform[1] * 3), 0, 3);
  const d2 = clamp(Math.round(deform[2] * 3), 0, 3);
  const d3 = clamp(Math.round(deform[3] * 3), 0, 3);
  return d0 | (d1 << 2) | (d2 << 4) | (d3 << 6);
}

export function unpackDeformByte(byte: number, out: [number, number, number, number]): void {
  out[0] = (byte & 3) / 3;
  out[1] = ((byte >>> 2) & 3) / 3;
  out[2] = ((byte >>> 4) & 3) / 3;
  out[3] = ((byte >>> 6) & 3) / 3;
}

/** Field presence / delta-skip bitmask per car entry in a replay keyframe. */
export const REPLAY_MASK_POS = 1 << 0;
export const REPLAY_MASK_POS_ABS = 1 << 1;
export const REPLAY_MASK_ROT = 1 << 2;
export const REPLAY_MASK_VEL = 1 << 3;
export const REPLAY_MASK_ANG = 1 << 4;
export const REPLAY_MASK_WHEELS = 1 << 5;
export const REPLAY_MASK_STATE = 1 << 6;
/** Written with every frame: its roof bar flashes. */
export const REPLAY_MASK_BEACON = 1 << 7;

export const REPLAY_FLAG_BRAKING = 1 << 0;
export const REPLAY_FLAG_DRIFTING = 1 << 1;
export const REPLAY_FLAG_AIRBORNE = 1 << 2;
export const REPLAY_FLAG_DETACH_FRONT_BUMPER = 1 << 3;
export const REPLAY_FLAG_DETACH_REAR_BUMPER = 1 << 4;
export const REPLAY_FLAG_DETACH_SPOILER = 1 << 5;
export const REPLAY_FLAG_DETACH_HOOD = 1 << 6;
export const REPLAY_FLAG_HEADLIGHTS = 1 << 7;

/** 2-millimeter fixed-point step used for int16 position deltas (±65.534 m/frame). */
export const REPLAY_POS_DELTA_UNIT_M = 0.002;
/** 1-millimeter fixed-point unit used for int32 absolute anchor positions. */
export const REPLAY_POS_ABS_UNIT_M = 0.001;
/** Raw uncompressed per-car byte budget used as baseline for compression ratio reporting. */
export const RAW_CAR_FRAME_BYTES = 116;

/** Growable binary writer backed by a contiguous Uint8Array + DataView. */
export class ReplayByteWriter {
  public bytes: Uint8Array;
  private view: DataView;
  public length = 0;

  constructor(initialCapacityBytes = 256 * 1024) {
    this.bytes = new Uint8Array(Math.max(4096, initialCapacityBytes));
    this.view = new DataView(this.bytes.buffer);
  }

  public clear(): void {
    this.length = 0;
  }

  /** Takes the first `count` bytes out and moves the rest up. */
  public dropFirst(count: number): void {
    this.bytes.copyWithin(0, count, this.length);
    this.length -= count;
  }

  private ensure(extra: number): void {
    const needed = this.length + extra;
    if (needed <= this.bytes.length) return;
    let nextCap = this.bytes.length * 2;
    while (nextCap < needed) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.bytes.subarray(0, this.length));
    this.bytes = next;
    this.view = new DataView(this.bytes.buffer);
  }

  public writeUint8(v: number): void {
    this.ensure(1);
    this.bytes[this.length++] = v & 0xff;
  }

  public writeInt16(v: number): void {
    this.ensure(2);
    this.view.setInt16(this.length, v, true);
    this.length += 2;
  }

  public writeUint16(v: number): void {
    this.ensure(2);
    this.view.setUint16(this.length, v & 0xffff, true);
    this.length += 2;
  }

  public writeInt32(v: number): void {
    this.ensure(4);
    this.view.setInt32(this.length, v | 0, true);
    this.length += 4;
  }

  public writeUint32(v: number): void {
    this.ensure(4);
    this.view.setUint32(this.length, v >>> 0, true);
    this.length += 4;
  }

  public writeFloat32(v: number): void {
    this.ensure(4);
    this.view.setFloat32(this.length, v, true);
    this.length += 4;
  }
}

export class ReplayByteReader {
  private readonly view: DataView;
  public offset = 0;

  constructor(private readonly bytes: Uint8Array, private readonly byteLength = bytes.length) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, byteLength);
  }

  public get eof(): boolean {
    return this.offset >= this.byteLength;
  }

  public readUint8(): number {
    return this.bytes[this.offset++];
  }

  public readInt16(): number {
    const v = this.view.getInt16(this.offset, true);
    this.offset += 2;
    return v;
  }

  public readUint16(): number {
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  public readInt32(): number {
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }

  public readUint32(): number {
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  public readFloat32(): number {
    const v = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return v;
  }
}
