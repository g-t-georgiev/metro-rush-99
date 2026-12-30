export const EPSILON = 1e-6;
export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** How long (x, z) is. Five times as quick as `Math.hypot`, and the same number in every browser and on the server: the square root is exact, `hypot` is each engine's own. */
export function flatLength(x: number, z: number): number {
  return Math.sqrt(x * x + z * z);
}

/** Frame-rate independent exponential smoothing. */
export function damp(current: number, target: number, lambda: number, dt: number): number {
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}

export function moveTowards(current: number, target: number, maxDelta: number): number {
  if (Math.abs(target - current) <= maxDelta) {
    return target;
  }
  return current + Math.sign(target - current) * maxDelta;
}

export function degToRad(deg: number): number {
  return deg * DEG2RAD;
}

export function radToDeg(rad: number): number {
  return rad * RAD2DEG;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export const vec3 = {
  create(x = 0, y = 0, z = 0): Vec3 {
    return { x, y, z };
  },

  clone(v: Readonly<Vec3>): Vec3 {
    return { x: v.x, y: v.y, z: v.z };
  },

  set(out: Vec3, x: number, y: number, z: number): Vec3 {
    out.x = x;
    out.y = y;
    out.z = z;
    return out;
  },

  copy(out: Vec3, a: Readonly<Vec3>): Vec3 {
    out.x = a.x;
    out.y = a.y;
    out.z = a.z;
    return out;
  },

  add(out: Vec3, a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 {
    out.x = a.x + b.x;
    out.y = a.y + b.y;
    out.z = a.z + b.z;
    return out;
  },

  sub(out: Vec3, a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 {
    out.x = a.x - b.x;
    out.y = a.y - b.y;
    out.z = a.z - b.z;
    return out;
  },

  scale(out: Vec3, a: Readonly<Vec3>, s: number): Vec3 {
    out.x = a.x * s;
    out.y = a.y * s;
    out.z = a.z * s;
    return out;
  },

  addScaled(out: Vec3, a: Readonly<Vec3>, b: Readonly<Vec3>, s: number): Vec3 {
    out.x = a.x + b.x * s;
    out.y = a.y + b.y * s;
    out.z = a.z + b.z * s;
    return out;
  },

  dot(a: Readonly<Vec3>, b: Readonly<Vec3>): number {
    return a.x * b.x + a.y * b.y + a.z * b.z;
  },

  cross(out: Vec3, a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 {
    const ax = a.x;
    const ay = a.y;
    const az = a.z;
    const bx = b.x;
    const by = b.y;
    const bz = b.z;
    out.x = ay * bz - az * by;
    out.y = az * bx - ax * bz;
    out.z = ax * by - ay * bx;
    return out;
  },

  lenSq(v: Readonly<Vec3>): number {
    return v.x * v.x + v.y * v.y + v.z * v.z;
  },

  len(v: Readonly<Vec3>): number {
    return Math.hypot(v.x, v.y, v.z);
  },

  distance(a: Readonly<Vec3>, b: Readonly<Vec3>): number {
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  },

  normalize(out: Vec3, a: Readonly<Vec3>): Vec3 {
    const l = Math.hypot(a.x, a.y, a.z);
    if (l > EPSILON) {
      const inv = 1 / l;
      out.x = a.x * inv;
      out.y = a.y * inv;
      out.z = a.z * inv;
    } else {
      out.x = 0;
      out.y = 0;
      out.z = 0;
    }
    return out;
  },

  lerp(out: Vec3, a: Readonly<Vec3>, b: Readonly<Vec3>, t: number): Vec3 {
    out.x = a.x + (b.x - a.x) * t;
    out.y = a.y + (b.y - a.y) * t;
    out.z = a.z + (b.z - a.z) * t;
    return out;
  },

  damp(out: Vec3, current: Readonly<Vec3>, target: Readonly<Vec3>, lambda: number, dt: number): Vec3 {
    const t = 1 - Math.exp(-lambda * dt);
    return vec3.lerp(out, current, target, t);
  },
};

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export const quat = {
  identity(): Quat {
    return { x: 0, y: 0, z: 0, w: 1 };
  },

  clone(q: Readonly<Quat>): Quat {
    return { x: q.x, y: q.y, z: q.z, w: q.w };
  },

  copy(out: Quat, q: Readonly<Quat>): Quat {
    out.x = q.x;
    out.y = q.y;
    out.z = q.z;
    out.w = q.w;
    return out;
  },

  set(out: Quat, x: number, y: number, z: number, w: number): Quat {
    out.x = x;
    out.y = y;
    out.z = z;
    out.w = w;
    return out;
  },

  setIdentity(out: Quat): Quat {
    out.x = 0;
    out.y = 0;
    out.z = 0;
    out.w = 1;
    return out;
  },

  fromAxisAngle(out: Quat, axis: Readonly<Vec3>, angleRad: number): Quat {
    const half = angleRad * 0.5;
    const s = Math.sin(half);
    out.x = axis.x * s;
    out.y = axis.y * s;
    out.z = axis.z * s;
    out.w = Math.cos(half);
    return out;
  },

  fromEulerYXZ(out: Quat, yaw: number, pitch: number, roll: number): Quat {
    const cy = Math.cos(yaw * 0.5);
    const sy = Math.sin(yaw * 0.5);
    const cp = Math.cos(pitch * 0.5);
    const sp = Math.sin(pitch * 0.5);
    const cr = Math.cos(roll * 0.5);
    const sr = Math.sin(roll * 0.5);

    out.x = cy * sp * cr + sy * cp * sr;
    out.y = sy * cp * cr - cy * sp * sr;
    out.z = cy * cp * sr - sy * sp * cr;
    out.w = cy * cp * cr + sy * sp * sr;
    return out;
  },

  multiply(out: Quat, a: Readonly<Quat>, b: Readonly<Quat>): Quat {
    const ax = a.x;
    const ay = a.y;
    const az = a.z;
    const aw = a.w;
    const bx = b.x;
    const by = b.y;
    const bz = b.z;
    const bw = b.w;

    out.x = ax * bw + aw * bx + ay * bz - az * by;
    out.y = ay * bw + aw * by + az * bx - ax * bz;
    out.z = az * bw + aw * bz + ax * by - ay * bx;
    out.w = aw * bw - ax * bx - ay * by - az * bz;
    return out;
  },

  normalize(out: Quat, q: Readonly<Quat>): Quat {
    const l = Math.hypot(q.x, q.y, q.z, q.w);
    if (l > EPSILON) {
      const inv = 1 / l;
      out.x = q.x * inv;
      out.y = q.y * inv;
      out.z = q.z * inv;
      out.w = q.w * inv;
    } else {
      out.x = 0;
      out.y = 0;
      out.z = 0;
      out.w = 1;
    }
    return out;
  },

  slerp(out: Quat, a: Readonly<Quat>, b: Readonly<Quat>, t: number): Quat {
    let bx = b.x;
    let by = b.y;
    let bz = b.z;
    let bw = b.w;

    let cosom = a.x * bx + a.y * by + a.z * bz + a.w * bw;
    if (cosom < 0) {
      cosom = -cosom;
      bx = -bx;
      by = -by;
      bz = -bz;
      bw = -bw;
    }

    let scale0: number;
    let scale1: number;
    if (1 - cosom > EPSILON) {
      const omega = Math.acos(clamp(cosom, -1, 1));
      const sinom = Math.sin(omega);
      scale0 = Math.sin((1 - t) * omega) / sinom;
      scale1 = Math.sin(t * omega) / sinom;
    } else {
      scale0 = 1 - t;
      scale1 = t;
    }

    out.x = scale0 * a.x + scale1 * bx;
    out.y = scale0 * a.y + scale1 * by;
    out.z = scale0 * a.z + scale1 * bz;
    out.w = scale0 * a.w + scale1 * bw;
    return out;
  },

  rotateVec3(out: Vec3, q: Readonly<Quat>, v: Readonly<Vec3>): Vec3 {
    const qx = q.x;
    const qy = q.y;
    const qz = q.z;
    const qw = q.w;
    const vx = v.x;
    const vy = v.y;
    const vz = v.z;

    const ix = qw * vx + qy * vz - qz * vy;
    const iy = qw * vy + qz * vx - qx * vz;
    const iz = qw * vz + qx * vy - qy * vx;
    const iw = -qx * vx - qy * vy - qz * vz;

    out.x = ix * qw + iw * -qx + iy * -qz - iz * -qy;
    out.y = iy * qw + iw * -qy + iz * -qx - ix * -qz;
    out.z = iz * qw + iw * -qz + ix * -qy - iy * -qx;
    return out;
  },

  /** Local +Z is forward, +X is right, +Y is up (or -Z forward; our engine uses +Z forward or -Z consistently: we use -Z forward, +X right, +Y up). */
  getForward(out: Vec3, q: Readonly<Quat>): Vec3 {
    return quat.rotateVec3(out, q, { x: 0, y: 0, z: -1 });
  },

  getRight(out: Vec3, q: Readonly<Quat>): Vec3 {
    return quat.rotateVec3(out, q, { x: 1, y: 0, z: 0 });
  },

  getUp(out: Vec3, q: Readonly<Quat>): Vec3 {
    return quat.rotateVec3(out, q, { x: 0, y: 1, z: 0 });
  },
};

export type Mat4 = Float32Array;

export const mat4 = {
  create(): Mat4 {
    const out = new Float32Array(16);
    out[0] = 1;
    out[5] = 1;
    out[10] = 1;
    out[15] = 1;
    return out;
  },

  identity(out: Mat4): Mat4 {
    out.fill(0);
    out[0] = 1;
    out[5] = 1;
    out[10] = 1;
    out[15] = 1;
    return out;
  },

  copy(out: Mat4, a: Mat4): Mat4 {
    out.set(a);
    return out;
  },

  multiply(out: Mat4, a: Mat4, b: Mat4): Mat4 {
    const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
    const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
    const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
    const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

    let b0 = b[0], b1 = b[1], b2 = b[2], b3 = b[3];
    out[0] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    out[1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    out[2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    out[3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

    b0 = b[4]; b1 = b[5]; b2 = b[6]; b3 = b[7];
    out[4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    out[5] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    out[6] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    out[7] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

    b0 = b[8]; b1 = b[9]; b2 = b[10]; b3 = b[11];
    out[8] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    out[9] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    out[10] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    out[11] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

    b0 = b[12]; b1 = b[13]; b2 = b[14]; b3 = b[15];
    out[12] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    out[13] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    out[14] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    out[15] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
    return out;
  },

  fromPositionQuatScale(out: Mat4, pos: Readonly<Vec3>, q: Readonly<Quat>, scale: Readonly<Vec3>): Mat4 {
    const x = q.x, y = q.y, z = q.z, w = q.w;
    const x2 = x + x;
    const y2 = y + y;
    const z2 = z + z;
    const xx = x * x2;
    const xy = x * y2;
    const xz = x * z2;
    const yy = y * y2;
    const yz = y * z2;
    const zz = z * z2;
    const wx = w * x2;
    const wy = w * y2;
    const wz = w * z2;

    const sx = scale.x;
    const sy = scale.y;
    const sz = scale.z;

    out[0] = (1 - (yy + zz)) * sx;
    out[1] = (xy + wz) * sx;
    out[2] = (xz - wy) * sx;
    out[3] = 0;

    out[4] = (xy - wz) * sy;
    out[5] = (1 - (xx + zz)) * sy;
    out[6] = (yz + wx) * sy;
    out[7] = 0;

    out[8] = (xz + wy) * sz;
    out[9] = (yz - wx) * sz;
    out[10] = (1 - (xx + yy)) * sz;
    out[11] = 0;

    out[12] = pos.x;
    out[13] = pos.y;
    out[14] = pos.z;
    out[15] = 1;
    return out;
  },

  perspective(out: Mat4, fovRad: number, aspect: number, near: number, far: number): Mat4 {
    const f = 1.0 / Math.tan(fovRad * 0.5);
    const nf = 1 / (near - far);
    out.fill(0);
    out[0] = f / aspect;
    out[5] = f;
    out[10] = (far + near) * nf;
    out[11] = -1;
    out[14] = 2 * far * near * nf;
    return out;
  },

  /** Inverse of a 4x4 matrix; returns null (and leaves `out`) when it has none. */
  invert(out: Mat4, a: Mat4): Mat4 | null {
    const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
    const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
    const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
    const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
    const b00 = a00 * a11 - a01 * a10;
    const b01 = a00 * a12 - a02 * a10;
    const b02 = a00 * a13 - a03 * a10;
    const b03 = a01 * a12 - a02 * a11;
    const b04 = a01 * a13 - a03 * a11;
    const b05 = a02 * a13 - a03 * a12;
    const b06 = a20 * a31 - a21 * a30;
    const b07 = a20 * a32 - a22 * a30;
    const b08 = a20 * a33 - a23 * a30;
    const b09 = a21 * a32 - a22 * a31;
    const b10 = a21 * a33 - a23 * a31;
    const b11 = a22 * a33 - a23 * a32;
    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (Math.abs(det) < 1e-12) return null;
    det = 1 / det;
    out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
    out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
    out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
    out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
    out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
    out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
    out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
    out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
    out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
    out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
    out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
    out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
    out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
    out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
    out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
    out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
    return out;
  },

  /** Orthographic projection (GL clip space, z in -1..1), like glOrtho. */
  ortho(out: Mat4, left: number, right: number, bottom: number, top: number, near: number, far: number): Mat4 {
    const lr = 1 / (left - right);
    const bt = 1 / (bottom - top);
    const nf = 1 / (near - far);
    out.fill(0);
    out[0] = -2 * lr;
    out[5] = -2 * bt;
    out[10] = 2 * nf;
    out[12] = (left + right) * lr;
    out[13] = (top + bottom) * bt;
    out[14] = (far + near) * nf;
    out[15] = 1;
    return out;
  },

  lookAt(out: Mat4, eye: Readonly<Vec3>, target: Readonly<Vec3>, up: Readonly<Vec3>): Mat4 {
    let zx = eye.x - target.x;
    let zy = eye.y - target.y;
    let zz = eye.z - target.z;
    let len = Math.hypot(zx, zy, zz);
    if (len < EPSILON) {
      zz = 1;
    } else {
      zx /= len;
      zy /= len;
      zz /= len;
    }

    let xx = up.y * zz - up.z * zy;
    let xy = up.z * zx - up.x * zz;
    let xz = up.x * zy - up.y * zx;
    len = Math.hypot(xx, xy, xz);
    if (len < EPSILON) {
      xx = 1;
      xy = 0;
      xz = 0;
    } else {
      xx /= len;
      xy /= len;
      xz /= len;
    }

    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;

    out[0] = xx;
    out[1] = yx;
    out[2] = zx;
    out[3] = 0;
    out[4] = xy;
    out[5] = yy;
    out[6] = zy;
    out[7] = 0;
    out[8] = xz;
    out[9] = yz;
    out[10] = zz;
    out[11] = 0;
    out[12] = -(xx * eye.x + xy * eye.y + xz * eye.z);
    out[13] = -(yx * eye.x + yy * eye.y + yz * eye.z);
    out[14] = -(zx * eye.x + zy * eye.y + zz * eye.z);
    out[15] = 1;
    return out;
  },
};

export interface AABB {
  min: Vec3;
  max: Vec3;
}

export interface FrustumPlane {
  nx: number;
  ny: number;
  nz: number;
  d: number;
}

export type Frustum = [
  FrustumPlane,
  FrustumPlane,
  FrustumPlane,
  FrustumPlane,
  FrustumPlane,
  FrustumPlane,
];

export function createFrustum(): Frustum {
  return [
    { nx: 0, ny: 0, nz: 0, d: 0 },
    { nx: 0, ny: 0, nz: 0, d: 0 },
    { nx: 0, ny: 0, nz: 0, d: 0 },
    { nx: 0, ny: 0, nz: 0, d: 0 },
    { nx: 0, ny: 0, nz: 0, d: 0 },
    { nx: 0, ny: 0, nz: 0, d: 0 },
  ];
}

function setPlane(p: FrustumPlane, a: number, b: number, c: number, d: number): void {
  const l = Math.hypot(a, b, c);
  if (l > EPSILON) {
    const inv = 1 / l;
    p.nx = a * inv;
    p.ny = b * inv;
    p.nz = c * inv;
    p.d = d * inv;
  }
}

/** Gribb-Hartmann frustum plane extraction from column-major viewProjection matrix. */
export function extractFrustumPlanes(out: Frustum, vp: Mat4): void {
  const m00 = vp[0], m01 = vp[4], m02 = vp[8], m03 = vp[12];
  const m10 = vp[1], m11 = vp[5], m12 = vp[9], m13 = vp[13];
  const m20 = vp[2], m21 = vp[6], m22 = vp[10], m23 = vp[14];
  const m30 = vp[3], m31 = vp[7], m32 = vp[11], m33 = vp[15];

  setPlane(out[0], m30 + m00, m31 + m01, m32 + m02, m33 + m03); // Left
  setPlane(out[1], m30 - m00, m31 - m01, m32 - m02, m33 - m03); // Right
  setPlane(out[2], m30 + m10, m31 + m11, m32 + m12, m33 + m13); // Bottom
  setPlane(out[3], m30 - m10, m31 - m11, m32 - m12, m33 - m13); // Top
  setPlane(out[4], m30 + m20, m31 + m21, m32 + m22, m33 + m23); // Near
  setPlane(out[5], m30 - m20, m31 - m21, m32 - m22, m33 - m23); // Far
}

export function isSphereInFrustum(frustum: Frustum, center: Readonly<Vec3>, radius: number): boolean {
  for (let i = 0; i < 6; i++) {
    const p = frustum[i];
    if (p.nx * center.x + p.ny * center.y + p.nz * center.z + p.d < -radius) {
      return false;
    }
  }
  return true;
}
