import { clamp, EPSILON, lerp, quat, Quat, vec3, Vec3 } from './math';

export interface StaticBoxCollider {
  kind: 'box';
  min: Vec3;
  max: Vec3;
}

export interface StaticRampCollider {
  kind: 'ramp';
  center: Vec3;
  width: number;
  height: number;
  length: number;
  yaw: number;
  cosYaw: number;
  sinYaw: number;
}

export type StaticCollider = StaticBoxCollider | StaticRampCollider;

export function createRampCollider(
  cx: number,
  baseY: number,
  cz: number,
  width: number,
  height: number,
  length: number,
  yawRad = 0,
): StaticRampCollider {
  return {
    kind: 'ramp',
    center: { x: cx, y: baseY, z: cz },
    width,
    height,
    length,
    yaw: yawRad,
    cosYaw: Math.cos(yawRad),
    sinYaw: Math.sin(yawRad),
  };
}

/**
 * Broadphase 2D XZ Spatial Hash Grid for fast O(1) collision queries across
 * hundreds of city skyscrapers, sidewalk curbs, and ramps.
 */
export class SpatialHashGrid {
  private readonly cellSize: number;
  private readonly cells = new Map<string, StaticCollider[]>();
  private readonly queryDedupe = new Set<StaticCollider>();

  constructor(cellSize = 32) {
    this.cellSize = cellSize;
  }

  public clear(): void {
    this.cells.clear();
  }

  private getBoundsXZ(col: StaticCollider): { minX: number; maxX: number; minZ: number; maxZ: number } {
    if (col.kind === 'box') {
      return { minX: col.min.x, maxX: col.max.x, minZ: col.min.z, maxZ: col.max.z };
    }
    const r = Math.hypot(col.width * 0.5, col.length * 0.5);
    return {
      minX: col.center.x - r,
      maxX: col.center.x + r,
      minZ: col.center.z - r,
      maxZ: col.center.z + r,
    };
  }

  public insert(col: StaticCollider): void {
    const b = this.getBoundsXZ(col);
    const ix0 = Math.floor(b.minX / this.cellSize);
    const ix1 = Math.floor(b.maxX / this.cellSize);
    const iz0 = Math.floor(b.minZ / this.cellSize);
    const iz1 = Math.floor(b.maxZ / this.cellSize);

    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const key = `${ix},${iz}`;
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = [];
          this.cells.set(key, bucket);
        }
        bucket.push(col);
      }
    }
  }

  public build(colliders: readonly StaticCollider[]): void {
    this.clear();
    for (let i = 0; i < colliders.length; i++) {
      this.insert(colliders[i]);
    }
  }

  public queryRadius(x: number, z: number, radius: number, out: StaticCollider[]): StaticCollider[] {
    out.length = 0;
    this.queryDedupe.clear();

    const ix0 = Math.floor((x - radius) / this.cellSize);
    const ix1 = Math.floor((x + radius) / this.cellSize);
    const iz0 = Math.floor((z - radius) / this.cellSize);
    const iz1 = Math.floor((z + radius) / this.cellSize);

    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const bucket = this.cells.get(`${ix},${iz}`);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const c = bucket[i];
          if (!this.queryDedupe.has(c)) {
            this.queryDedupe.add(c);
            out.push(c);
          }
        }
      }
    }
    return out;
  }
}

export interface RayHit {
  distance: number;
  point: Vec3;
  normal: Vec3;
}

function worldToRampLocal(ramp: StaticRampCollider, wx: number, wz: number): { lx: number; lz: number } {
  const dx = wx - ramp.center.x;
  const dz = wz - ramp.center.z;
  const lx = dx * ramp.cosYaw - dz * ramp.sinYaw;
  const lz = dx * ramp.sinYaw + dz * ramp.cosYaw;
  return { lx, lz };
}

function rampLocalNormalToWorld(ramp: StaticRampCollider, ly: number, lz: number): Vec3 {
  return { x: lz * ramp.sinYaw, y: ly, z: lz * ramp.cosYaw };
}

export function getRampSurfaceAt(
  ramp: StaticRampCollider,
  wx: number,
  wz: number,
): { y: number; normal: Vec3 } | null {
  const { lx, lz } = worldToRampLocal(ramp, wx, wz);
  const hw = ramp.width * 0.5;
  const hl = ramp.length * 0.5;
  if (lx < -hw || lx > hw || lz < -hl || lz > hl) {
    return null;
  }
  const t = clamp((hl - lz) / ramp.length, 0, 1);
  const y = ramp.center.y + ramp.height * t;
  const slopeLen = Math.hypot(ramp.height, ramp.length);
  const ly = ramp.length / slopeLen;
  const lnz = ramp.height / slopeLen;
  return { y, normal: rampLocalNormalToWorld(ramp, ly, lnz) };
}

export function raycastWorld(
  origin: Readonly<Vec3>,
  dir: Readonly<Vec3>,
  maxDist: number,
  colliders: readonly StaticCollider[],
): RayHit | null {
  let bestDist = maxDist + 1;
  let bestPoint: Vec3 | null = null;
  let bestNormal: Vec3 | null = null;

  // Ground plane y = 0
  if (dir.y < -EPSILON) {
    const t = -origin.y / dir.y;
    if (t >= 0 && t <= maxDist && t < bestDist) {
      bestDist = t;
      bestPoint = { x: origin.x + dir.x * t, y: 0, z: origin.z + dir.z * t };
      bestNormal = { x: 0, y: 1, z: 0 };
    }
  }

  for (let i = 0; i < colliders.length; i++) {
    const col = colliders[i];
    if (col.kind === 'box') {
      let tmin = 0;
      let tmax = maxDist;
      let hitNx = 0;
      let hitNy = 0;
      let hitNz = 0;

      if (Math.abs(dir.x) < EPSILON) {
        if (origin.x < col.min.x || origin.x > col.max.x) continue;
      } else {
        const inv = 1 / dir.x;
        let t1 = (col.min.x - origin.x) * inv;
        let t2 = (col.max.x - origin.x) * inv;
        let nx = -1;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
          nx = 1;
        }
        if (t1 > tmin) {
          tmin = t1;
          hitNx = nx;
          hitNy = 0;
          hitNz = 0;
        }
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) continue;
      }

      if (Math.abs(dir.y) < EPSILON) {
        if (origin.y < col.min.y || origin.y > col.max.y) continue;
      } else {
        const inv = 1 / dir.y;
        let t1 = (col.min.y - origin.y) * inv;
        let t2 = (col.max.y - origin.y) * inv;
        let ny = -1;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
          ny = 1;
        }
        if (t1 > tmin) {
          tmin = t1;
          hitNx = 0;
          hitNy = ny;
          hitNz = 0;
        }
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) continue;
      }

      if (Math.abs(dir.z) < EPSILON) {
        if (origin.z < col.min.z || origin.z > col.max.z) continue;
      } else {
        const inv = 1 / dir.z;
        let t1 = (col.min.z - origin.z) * inv;
        let t2 = (col.max.z - origin.z) * inv;
        let nz = -1;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
          nz = 1;
        }
        if (t1 > tmin) {
          tmin = t1;
          hitNx = 0;
          hitNy = 0;
          hitNz = nz;
        }
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) continue;
      }

      if (tmin >= 0 && tmin < bestDist) {
        bestDist = tmin;
        bestPoint = {
          x: origin.x + dir.x * tmin,
          y: origin.y + dir.y * tmin,
          z: origin.z + dir.z * tmin,
        };
        bestNormal = { x: hitNx, y: hitNy, z: hitNz };
      }
    } else {
      if (dir.y >= -EPSILON) continue;
      let t = (col.center.y + col.height * 0.5 - origin.y) / dir.y;
      t = clamp(t, 0, maxDist);
      for (let iter = 0; iter < 3; iter++) {
        const px = origin.x + dir.x * t;
        const pz = origin.z + dir.z * t;
        const surf = getRampSurfaceAt(col, px, pz);
        if (!surf) {
          t = -1;
          break;
        }
        t = (surf.y - origin.y) / dir.y;
      }
      if (t >= 0 && t <= maxDist && t < bestDist) {
        const px = origin.x + dir.x * t;
        const py = origin.y + dir.y * t;
        const pz = origin.z + dir.z * t;
        const surf = getRampSurfaceAt(col, px, pz);
        if (surf && Math.abs(py - surf.y) < 0.45) {
          bestDist = t;
          bestPoint = { x: px, y: surf.y, z: pz };
          bestNormal = surf.normal;
        }
      }
    }
  }

  if (bestPoint && bestNormal) {
    return { distance: bestDist, point: bestPoint, normal: bestNormal };
  }
  return null;
}

export type PropKind = 'crate' | 'barrel' | 'pole' | 'hydrant';

export interface DynamicPropBody {
  id: number;
  kind: PropKind;
  position: Vec3;
  prevPosition: Vec3;
  rotation: Quat;
  prevRotation: Quat;
  velocity: Vec3;
  angularVelocity: Vec3;
  halfExtents: Vec3;
  radius: number;
  mass: number;
  hitOnce: boolean;
  tint: [number, number, number, number];
}

export function stepDynamicProps(
  props: DynamicPropBody[],
  arenaHalfExtent: number,
  dt: number,
): void {
  const gravity = -24;
  for (let i = 0; i < props.length; i++) {
    const p = props[i];
    vec3.copy(p.prevPosition, p.position);
    quat.copy(p.prevRotation, p.rotation);

    const speedSq = vec3.lenSq(p.velocity) + vec3.lenSq(p.angularVelocity);
    const restingY = p.halfExtents.y;
    if (p.position.y <= restingY + 0.01 && speedSq < 0.002) {
      vec3.set(p.velocity, 0, 0, 0);
      vec3.set(p.angularVelocity, 0, 0, 0);
      p.position.y = restingY;
      continue;
    }

    p.velocity.y += gravity * dt;
    p.position.x += p.velocity.x * dt;
    p.position.y += p.velocity.y * dt;
    p.position.z += p.velocity.z * dt;

    const wx = p.angularVelocity.x;
    const wy = p.angularVelocity.y;
    const wz = p.angularVelocity.z;
    const wMag = Math.hypot(wx, wy, wz);
    if (wMag > EPSILON) {
      const dq: Quat = { x: 0, y: 0, z: 0, w: 1 };
      quat.fromAxisAngle(dq, { x: wx / wMag, y: wy / wMag, z: wz / wMag }, wMag * dt);
      const nextQ: Quat = { x: 0, y: 0, z: 0, w: 1 };
      quat.multiply(nextQ, dq, p.rotation);
      quat.normalize(p.rotation, nextQ);
    }

    const minCenterY = p.halfExtents.y * 0.85;
    if (p.position.y < minCenterY) {
      p.position.y = minCenterY;
      if (p.velocity.y < -1.5) {
        p.velocity.y = -p.velocity.y * 0.38;
      } else {
        p.velocity.y = 0;
      }
      p.velocity.x *= Math.pow(0.08, dt);
      p.velocity.z *= Math.pow(0.08, dt);
      p.angularVelocity.x *= Math.pow(0.06, dt);
      p.angularVelocity.y *= Math.pow(0.12, dt);
      p.angularVelocity.z *= Math.pow(0.06, dt);
    } else {
      p.velocity.x *= Math.pow(0.75, dt);
      p.velocity.z *= Math.pow(0.75, dt);
      p.angularVelocity.x *= Math.pow(0.65, dt);
      p.angularVelocity.y *= Math.pow(0.65, dt);
      p.angularVelocity.z *= Math.pow(0.65, dt);
    }

    const bound = arenaHalfExtent - p.radius;
    if (p.position.x < -bound) {
      p.position.x = -bound;
      p.velocity.x = Math.abs(p.velocity.x) * 0.5;
    } else if (p.position.x > bound) {
      p.position.x = bound;
      p.velocity.x = -Math.abs(p.velocity.x) * 0.5;
    }
    if (p.position.z < -bound) {
      p.position.z = -bound;
      p.velocity.z = Math.abs(p.velocity.z) * 0.5;
    } else if (p.position.z > bound) {
      p.position.z = bound;
      p.velocity.z = -Math.abs(p.velocity.z) * 0.5;
    }
  }
}

export interface WheelState {
  localOffset: Vec3;
  isFront: boolean;
  worldHitPoint: Vec3;
  suspensionCompression: number;
  grounded: boolean;
  steerAngle: number;
  spinAngle: number;
  visualYOffset: number;
}

export interface VehicleConfig {
  mass: number;
  halfWidth: number;
  halfHeight: number;
  halfLength: number;
  wheelRadius: number;
  suspensionRestLength: number;
  springStiffness: number;
  damperStiffness: number;
  engineForce: number;
  reverseForce: number;
  brakeForce: number;
  topSpeedMs: number;
}

export const DEFAULT_ARCADE_CAR_CONFIG: VehicleConfig = {
  mass: 1350,
  halfWidth: 0.96,
  halfHeight: 0.44,
  halfLength: 2.15,
  wheelRadius: 0.36,
  suspensionRestLength: 0.44,
  springStiffness: 42000,
  damperStiffness: 5200,
  engineForce: 17200,
  reverseForce: 9800,
  brakeForce: 23000,
  topSpeedMs: 53, // ~190 km/h city sprint top speed
};

export class RaycastVehicle {
  public readonly config: VehicleConfig;

  public readonly position: Vec3 = vec3.create(0, 1.0, 0);
  public readonly prevPosition: Vec3 = vec3.create(0, 1.0, 0);
  public readonly rotation: Quat = quat.identity();
  public readonly prevRotation: Quat = quat.identity();

  public readonly velocity: Vec3 = vec3.create(0, 0, 0);
  public readonly angularVelocity: Vec3 = vec3.create(0, 0, 0);

  public readonly wheels: [WheelState, WheelState, WheelState, WheelState];

  public visualPitch = 0;
  public visualRoll = 0;
  public steerInputSmoothed = 0;
  public forwardSpeedMs = 0;
  public isDrifting = false;
  public groundedCount = 0;
  public propsSmashed = 0;

  private readonly spawnPos: Vec3 = vec3.create(0, 1.0, 0);
  private readonly spawnYaw: number;

  private readonly tmpForward = vec3.create();
  private readonly tmpRight = vec3.create();
  private readonly tmpUp = vec3.create();
  private readonly tmpDown = vec3.create();
  private readonly tmpForce = vec3.create();
  private readonly tmpTorque = vec3.create();
  private readonly nearbyScratch: StaticCollider[] = [];

  constructor(spawnX = 0, spawnY = 0.85, spawnZ = 32, spawnYawRad = 0, config = DEFAULT_ARCADE_CAR_CONFIG) {
    this.config = config;
    this.spawnYaw = spawnYawRad;
    vec3.set(this.spawnPos, spawnX, spawnY, spawnZ);

    const makeWheel = (x: number, y: number, z: number, isFront: boolean): WheelState => ({
      localOffset: { x, y, z },
      isFront,
      worldHitPoint: vec3.create(),
      suspensionCompression: 0.4,
      grounded: false,
      steerAngle: 0,
      spinAngle: 0,
      visualYOffset: -0.22,
    });

    this.wheels = [
      makeWheel(-0.85, 0.08, -1.32, true),
      makeWheel(0.85, 0.08, -1.32, true),
      makeWheel(-0.87, 0.08, 1.32, false),
      makeWheel(0.87, 0.08, 1.32, false),
    ];

    this.reset();
  }

  public reset(x = this.spawnPos.x, y = this.spawnPos.y, z = this.spawnPos.z, yaw = this.spawnYaw): void {
    vec3.set(this.position, x, y, z);
    vec3.set(this.prevPosition, x, y, z);
    quat.fromEulerYXZ(this.rotation, yaw, 0, 0);
    quat.copy(this.prevRotation, this.rotation);
    vec3.set(this.velocity, 0, 0, 0);
    vec3.set(this.angularVelocity, 0, 0, 0);
    this.visualPitch = 0;
    this.visualRoll = 0;
    this.steerInputSmoothed = 0;
    this.forwardSpeedMs = 0;
    this.isDrifting = false;
  }

  public step(
    inputs: { throttle: number; brake: number; steer: number; handbrake: boolean },
    collidersOrGrid: readonly StaticCollider[] | SpatialHashGrid,
    props: DynamicPropBody[],
    arenaHalfExtent: number,
    dt: number,
  ): void {
    vec3.copy(this.prevPosition, this.position);
    quat.copy(this.prevRotation, this.rotation);

    const colliders =
      collidersOrGrid instanceof SpatialHashGrid
        ? collidersOrGrid.queryRadius(this.position.x, this.position.z, 18, this.nearbyScratch)
        : collidersOrGrid;

    const cfg = this.config;
    const gravity = -24.5;

    quat.getForward(this.tmpForward, this.rotation);
    quat.getRight(this.tmpRight, this.rotation);
    quat.getUp(this.tmpUp, this.rotation);

    vec3.set(
      this.tmpDown,
      -this.tmpUp.x * 0.55,
      lerp(-1, -this.tmpUp.y, 0.55),
      -this.tmpUp.z * 0.55,
    );
    vec3.normalize(this.tmpDown, this.tmpDown);

    vec3.set(this.tmpForce, 0, cfg.mass * gravity, 0);
    vec3.set(this.tmpTorque, 0, 0, 0);

    const rayMax = cfg.suspensionRestLength + cfg.wheelRadius;
    this.groundedCount = 0;

    const steerRate = Math.abs(inputs.steer) > 0.05 ? 9.5 : 13.0;
    this.steerInputSmoothed = lerp(this.steerInputSmoothed, inputs.steer, 1 - Math.exp(-steerRate * dt));

    const speedAbs = vec3.len(this.velocity);
    const speedNorm = clamp(speedAbs / cfg.topSpeedMs, 0, 1);
    const maxSteerAngle = lerp(0.56, 0.24, Math.pow(speedNorm, 0.75));
    const frontSteerAngle = this.steerInputSmoothed * maxSteerAngle;

    this.forwardSpeedMs = vec3.dot(this.velocity, this.tmpForward);
    const lateralSpeed = vec3.dot(this.velocity, this.tmpRight);

    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const worldAnchor = vec3.create();
      quat.rotateVec3(worldAnchor, this.rotation, w.localOffset);
      const rVec = vec3.clone(worldAnchor);
      vec3.add(worldAnchor, worldAnchor, this.position);

      const hit = raycastWorld(worldAnchor, this.tmpDown, rayMax, colliders);
      if (hit) {
        this.groundedCount++;
        w.grounded = true;
        vec3.copy(w.worldHitPoint, hit.point);

        const currentLength = clamp(hit.distance - cfg.wheelRadius, 0, cfg.suspensionRestLength);
        const compression = clamp(
          (cfg.suspensionRestLength - currentLength) / cfg.suspensionRestLength,
          0,
          1,
        );
        const compressionVel = (compression - w.suspensionCompression) / dt;
        w.suspensionCompression = compression;

        const springForce = compression * cfg.springStiffness;
        const damperForce = compressionVel * cfg.damperStiffness * cfg.suspensionRestLength;
        const normalForce = clamp(springForce + damperForce, 0, cfg.mass * 42);

        const fDirX = lerp(hit.normal.x, 0, 0.25);
        const fDirY = lerp(hit.normal.y, 1, 0.25);
        const fDirZ = lerp(hit.normal.z, 0, 0.25);
        const fx = fDirX * normalForce;
        const fy = fDirY * normalForce;
        const fz = fDirZ * normalForce;

        this.tmpForce.x += fx;
        this.tmpForce.y += fy;
        this.tmpForce.z += fz;

        this.tmpTorque.x += (rVec.y * fz - rVec.z * fy) * 0.65;
        this.tmpTorque.z += (rVec.x * fy - rVec.y * fx) * 0.65;

        w.visualYOffset = -currentLength + w.localOffset.y;
      } else {
        w.grounded = false;
        w.suspensionCompression = lerp(w.suspensionCompression, 0, 10 * dt);
        w.visualYOffset = -cfg.suspensionRestLength + w.localOffset.y;
      }

      w.steerAngle = w.isFront ? frontSteerAngle : 0;
      w.spinAngle -= (this.forwardSpeedMs / cfg.wheelRadius) * dt;
    }

    if (this.groundedCount > 0) {
      const tractionScale = 0.4 + 0.6 * (this.groundedCount / 4);

      let longForce = 0;
      if (inputs.throttle > 0.01) {
        if (this.forwardSpeedMs < -2.0) {
          longForce += cfg.brakeForce * inputs.throttle;
        } else {
          const topRatio = clamp(this.forwardSpeedMs / cfg.topSpeedMs, 0, 1);
          const accelCurve = 1.0 - Math.pow(topRatio, 2.2);
          longForce += cfg.engineForce * inputs.throttle * accelCurve;
        }
      }

      if (inputs.brake > 0.01) {
        if (this.forwardSpeedMs > 1.8) {
          longForce -= cfg.brakeForce * inputs.brake;
        } else if (this.forwardSpeedMs > -20) {
          longForce -= cfg.reverseForce * inputs.brake;
        }
      }

      if (inputs.handbrake && Math.abs(this.forwardSpeedMs) > 1.0) {
        longForce -= Math.sign(this.forwardSpeedMs) * cfg.brakeForce * 0.45;
      }

      if (inputs.throttle < 0.01 && inputs.brake < 0.01) {
        longForce -= this.forwardSpeedMs * 110;
      }

      this.tmpForce.x += this.tmpForward.x * longForce * tractionScale;
      this.tmpForce.y += this.tmpForward.y * longForce * tractionScale;
      this.tmpForce.z += this.tmpForward.z * longForce * tractionScale;

      const driftActive =
        (inputs.handbrake && Math.abs(this.forwardSpeedMs) > 6.5) ||
        (Math.abs(lateralSpeed) > 6.0 && Math.abs(this.forwardSpeedMs) > 10.0);
      this.isDrifting = driftActive;

      const lateralGrip = inputs.handbrake ? 3.2 : 11.2;
      const latKillAccel = -lateralSpeed * lateralGrip * tractionScale;
      this.tmpForce.x += this.tmpRight.x * latKillAccel * cfg.mass;
      this.tmpForce.z += this.tmpRight.z * latKillAccel * cfg.mass;

      const forwardSign = this.forwardSpeedMs >= -0.5 ? 1 : -1;
      const steerSpeedFactor = clamp(Math.abs(this.forwardSpeedMs) / 7.5, 0, 1);
      const driftTurnBoost = inputs.handbrake ? 1.38 : 1.0;
      const targetYawRate =
        this.steerInputSmoothed *
        2.95 *
        steerSpeedFactor *
        forwardSign *
        driftTurnBoost *
        lerp(1.0, 0.65, speedNorm);

      const currentYaw = vec3.dot(this.angularVelocity, this.tmpUp);
      const yawAccel = (targetYawRate - currentYaw) * (inputs.handbrake ? 10.0 : 14.5);
      this.tmpTorque.x += this.tmpUp.x * yawAccel * 900;
      this.tmpTorque.y += this.tmpUp.y * yawAccel * 900;
      this.tmpTorque.z += this.tmpUp.z * yawAccel * 900;
    } else {
      this.isDrifting = false;
      const pitchErr = this.tmpForward.y;
      const rollErr = -this.tmpRight.y;
      this.angularVelocity.x = lerp(this.angularVelocity.x, -pitchErr * 1.4, 2.2 * dt);
      this.angularVelocity.z = lerp(this.angularVelocity.z, -rollErr * 1.4, 2.2 * dt);
    }

    const invMass = 1 / cfg.mass;
    this.velocity.x += this.tmpForce.x * invMass * dt;
    this.velocity.y += this.tmpForce.y * invMass * dt;
    this.velocity.z += this.tmpForce.z * invMass * dt;

    const ixInv = 1 / 1900;
    const iyInv = 1 / 2500;
    const izInv = 1 / 1200;

    const localTx = vec3.dot(this.tmpTorque, this.tmpRight);
    const localTy = vec3.dot(this.tmpTorque, this.tmpUp);
    const localTz = vec3.dot(this.tmpTorque, this.tmpForward);

    this.angularVelocity.x +=
      (this.tmpRight.x * localTx * ixInv + this.tmpUp.x * localTy * iyInv + this.tmpForward.x * localTz * izInv) * dt;
    this.angularVelocity.y +=
      (this.tmpRight.y * localTx * ixInv + this.tmpUp.y * localTy * iyInv + this.tmpForward.y * localTz * izInv) * dt;
    this.angularVelocity.z +=
      (this.tmpRight.z * localTx * ixInv + this.tmpUp.z * localTy * iyInv + this.tmpForward.z * localTz * izInv) * dt;

    const angDamp = this.groundedCount > 0 ? Math.pow(0.015, dt) : Math.pow(0.35, dt);
    const yawDamp = Math.pow(0.08, dt);
    this.angularVelocity.x *= angDamp;
    this.angularVelocity.z *= angDamp;
    this.angularVelocity.y *= yawDamp;

    this.position.x += this.velocity.x * dt;
    this.position.y += this.velocity.y * dt;
    this.position.z += this.velocity.z * dt;

    const wMag = vec3.len(this.angularVelocity);
    if (wMag > EPSILON) {
      const dq: Quat = { x: 0, y: 0, z: 0, w: 1 };
      quat.fromAxisAngle(
        dq,
        {
          x: this.angularVelocity.x / wMag,
          y: this.angularVelocity.y / wMag,
          z: this.angularVelocity.z / wMag,
        },
        wMag * dt,
      );
      const nextQ: Quat = { x: 0, y: 0, z: 0, w: 1 };
      quat.multiply(nextQ, dq, this.rotation);
      quat.normalize(this.rotation, nextQ);
    }

    this.resolveStaticCollisions(colliders, arenaHalfExtent);
    this.resolvePropCollisions(props);

    quat.getUp(this.tmpUp, this.rotation);
    if (this.tmpUp.y < 0.25 && speedAbs < 2.2) {
      const upright: Quat = { x: 0, y: this.rotation.y, z: 0, w: this.rotation.w };
      quat.normalize(upright, upright);
      quat.slerp(this.rotation, this.rotation, upright, 6 * dt);
      this.position.y = Math.max(this.position.y, 0.85);
    }

    const accelSign = inputs.throttle - inputs.brake;
    const targetPitch =
      this.groundedCount > 0
        ? clamp(accelSign * 0.045 - this.velocity.y * 0.008, -0.09, 0.09)
        : clamp(this.velocity.y * 0.012, -0.15, 0.15);
    const targetRoll =
      this.groundedCount > 0
        ? clamp(-lateralSpeed * 0.013 - this.steerInputSmoothed * (speedNorm * 0.055), -0.13, 0.13)
        : 0;

    this.visualPitch = lerp(this.visualPitch, targetPitch, 10 * dt);
    this.visualRoll = lerp(this.visualRoll, targetRoll, 11 * dt);
  }

  private resolveStaticCollisions(colliders: readonly StaticCollider[], arenaHalfExtent: number): void {
    const cfg = this.config;
    const bodyRadius = 1.05;
    const minChassisY = 0.42;
    if (this.position.y < minChassisY) {
      this.position.y = minChassisY;
      if (this.velocity.y < 0) this.velocity.y = 0;
    }

    quat.getForward(this.tmpForward, this.rotation);
    const sampleOffsets = [-1.25, 0, 1.25];
    const wallLimit = arenaHalfExtent - bodyRadius;

    for (let s = 0; s < sampleOffsets.length; s++) {
      const off = sampleOffsets[s];
      const sx = this.position.x + this.tmpForward.x * off;
      const sz = this.position.z + this.tmpForward.z * off;

      if (sx < -wallLimit) {
        this.position.x += -wallLimit - sx;
        if (this.velocity.x < 0) {
          this.velocity.x = -this.velocity.x * 0.18;
          this.velocity.z *= 0.94;
        }
      } else if (sx > wallLimit) {
        this.position.x -= sx - wallLimit;
        if (this.velocity.x > 0) {
          this.velocity.x = -this.velocity.x * 0.18;
          this.velocity.z *= 0.94;
        }
      }

      if (sz < -wallLimit) {
        this.position.z += -wallLimit - sz;
        if (this.velocity.z < 0) {
          this.velocity.z = -this.velocity.z * 0.18;
          this.velocity.x *= 0.94;
        }
      } else if (sz > wallLimit) {
        this.position.z -= sz - wallLimit;
        if (this.velocity.z > 0) {
          this.velocity.z = -this.velocity.z * 0.18;
          this.velocity.x *= 0.94;
        }
      }
    }

    for (let i = 0; i < colliders.length; i++) {
      const col = colliders[i];
      if (col.kind === 'box') {
        for (let s = 0; s < sampleOffsets.length; s++) {
          const off = sampleOffsets[s];
          const sx = this.position.x + this.tmpForward.x * off;
          const sy = this.position.y + this.tmpForward.y * off;
          const sz = this.position.z + this.tmpForward.z * off;

          const closestX = clamp(sx, col.min.x, col.max.x);
          const closestY = clamp(sy, col.min.y, col.max.y);
          const closestZ = clamp(sz, col.min.z, col.max.z);

          const dx = sx - closestX;
          const dy = sy - closestY;
          const dz = sz - closestZ;
          const distSq = dx * dx + dy * dy + dz * dz;

          const effR = bodyRadius;
          const vertR = cfg.halfHeight + 0.18;

          if (distSq < effR * effR) {
            if (sy >= col.max.y - 0.15 && Math.abs(dy) < vertR) {
              const pushY = col.max.y + vertR - sy;
              if (pushY > 0 && pushY < 0.7) {
                this.position.y += pushY;
                if (this.velocity.y < 0) this.velocity.y = 0;
                continue;
              }
            }

            if (sy + vertR > col.min.y + 0.1 && sy - vertR < col.max.y - 0.15) {
              const hDist = Math.hypot(dx, dz);
              if (hDist > EPSILON) {
                const nx = dx / hDist;
                const nz = dz / hDist;
                const pen = effR - hDist;
                if (pen > 0) {
                  this.position.x += nx * pen;
                  this.position.z += nz * pen;
                  const vn = this.velocity.x * nx + this.velocity.z * nz;
                  if (vn < 0) {
                    this.velocity.x -= nx * vn * 1.18;
                    this.velocity.z -= nz * vn * 1.18;
                    this.velocity.x *= 0.95;
                    this.velocity.z *= 0.95;
                  }
                }
              } else {
                const penLeft = sx - col.min.x;
                const penRight = col.max.x - sx;
                const penFront = sz - col.min.z;
                const penBack = col.max.z - sz;
                const minPen = Math.min(penLeft, penRight, penFront, penBack);
                if (minPen === penLeft) {
                  this.position.x -= penLeft + effR;
                  if (this.velocity.x > 0) this.velocity.x *= -0.2;
                } else if (minPen === penRight) {
                  this.position.x += penRight + effR;
                  if (this.velocity.x < 0) this.velocity.x *= -0.2;
                } else if (minPen === penFront) {
                  this.position.z -= penFront + effR;
                  if (this.velocity.z > 0) this.velocity.z *= -0.2;
                } else {
                  this.position.z += penBack + effR;
                  if (this.velocity.z < 0) this.velocity.z *= -0.2;
                }
              }
            }
          }
        }
      } else {
        const surf = getRampSurfaceAt(col, this.position.x, this.position.z);
        if (surf) {
          const minBodyY = surf.y + cfg.halfHeight + 0.08;
          if (this.position.y < minBodyY && this.position.y > surf.y - 1.2) {
            this.position.y = minBodyY;
            const vn = vec3.dot(this.velocity, surf.normal);
            if (vn < 0) {
              this.velocity.x -= surf.normal.x * vn;
              this.velocity.y -= surf.normal.y * vn;
              this.velocity.z -= surf.normal.z * vn;
            }
          }
        }
      }
    }
  }

  private resolvePropCollisions(props: DynamicPropBody[]): void {
    quat.getForward(this.tmpForward, this.rotation);
    const carRadius = 1.25;
    const sampleOffsets = [-1.05, 0, 1.05];

    for (let i = 0; i < props.length; i++) {
      const prop = props[i];
      for (let s = 0; s < sampleOffsets.length; s++) {
        const off = sampleOffsets[s];
        const cx = this.position.x + this.tmpForward.x * off;
        const cy = this.position.y;
        const cz = this.position.z + this.tmpForward.z * off;

        const dx = prop.position.x - cx;
        const dy = prop.position.y - cy;
        const dz = prop.position.z - cz;
        const minDist = carRadius + prop.radius;
        const distSq = dx * dx + dz * dz;

        if (distSq < minDist * minDist && Math.abs(dy) < 2.2) {
          const dist = Math.sqrt(distSq) || 0.01;
          const nx = dx / dist;
          const nz = dz / dist;
          const pen = minDist - dist;

          prop.position.x += nx * pen * 1.05;
          prop.position.z += nz * pen * 1.05;

          const carSpeed = vec3.len(this.velocity);
          const launchScale = Math.max(carSpeed * 1.35, 8.5);
          const massFactor = clamp(120 / prop.mass, 0.7, 1.8);

          prop.velocity.x = this.velocity.x * 1.15 + nx * launchScale * 0.45 * massFactor;
          prop.velocity.z = this.velocity.z * 1.15 + nz * launchScale * 0.45 * massFactor;
          prop.velocity.y = Math.max(prop.velocity.y, clamp(carSpeed * 0.36 + 3.8, 3.5, 16) * massFactor);

          prop.angularVelocity.x = (nz * 11 + (prop.id % 5) - 2) * massFactor;
          prop.angularVelocity.y = ((prop.id % 7) - 3) * 2.5;
          prop.angularVelocity.z = (-nx * 11 + (prop.id % 3) - 1) * massFactor;

          if (!prop.hitOnce && carSpeed > 3.5) {
            prop.hitOnce = true;
            this.propsSmashed++;
          }

          const slowFactor = prop.kind === 'pole' || prop.kind === 'hydrant' ? 0.985 : 0.975;
          this.velocity.x *= slowFactor;
          this.velocity.z *= slowFactor;
          break;
        }
      }
    }
  }
}
