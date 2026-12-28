import { mat4, quat, vec3, Vec3 } from '@metro/sim/engine/math';
import { createBoxMesh } from './mesh';
import { GPUMesh, InstancedMeshBatch, WebGL2Renderer } from './renderer';

export interface Particle {
  active: boolean;
  pos: Vec3;
  vel: Vec3;
  scale: Vec3;
  tint: [number, number, number, number];
  age: number;
  life: number;
  gravity: number;
}

export type WeatherMode = 'clear' | 'cloudy' | 'rain' | 'snow';

/** How long a puff of smoke from a damaged car lasts, s. */
export const DAMAGE_SMOKE_SEC = 0.75;

export class ParticleSystem {
  private readonly particles: Particle[] = [];
  private readonly maxParticles: number;
  public readonly batch: InstancedMeshBatch;
  private readonly tmpMat = mat4.create();
  private readonly tmpQuat = quat.identity();
  private writeCursor = 0;

  constructor(renderer: WebGL2Renderer, whiteTexture: WebGLTexture, maxParticles = 380) {
    this.maxParticles = maxParticles;
    const unitCube: GPUMesh = renderer.uploadMesh(createBoxMesh(1, 1, 1, [1, 1, 1], 1));
    this.batch = renderer.createInstancedBatch(unitCube, whiteTexture, maxParticles);
    // Smoke, sparks and rain: too small and short-lived to be worth a shadow.
    this.batch.castShadow = false;

    for (let i = 0; i < maxParticles; i++) {
      this.particles.push({
        active: false,
        pos: vec3.create(),
        vel: vec3.create(),
        scale: vec3.create(0.2, 0.2, 0.2),
        tint: [1, 1, 1, 1],
        age: 0,
        life: 1,
        gravity: 0,
      });
    }
  }

  public spawn(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    sx: number,
    sy: number,
    sz: number,
    tint: [number, number, number, number],
    life = 0.7,
    gravity = 0,
  ): void {
    const p = this.particles[this.writeCursor];
    this.writeCursor = (this.writeCursor + 1) % this.maxParticles;

    p.active = true;
    vec3.set(p.pos, x, y, z);
    vec3.set(p.vel, vx, vy, vz);
    vec3.set(p.scale, sx, sy, sz);
    p.tint = tint;
    p.age = 0;
    p.life = life;
    p.gravity = gravity;
  }

  public spawnDriftSmoke(x: number, y: number, z: number, color: [number, number, number] = [0.85, 0.87, 0.9]): void {
    this.spawn(
      x + (Math.random() - 0.5) * 0.4,
      y + 0.15,
      z + (Math.random() - 0.5) * 0.4,
      (Math.random() - 0.5) * 1.6,
      0.8 + Math.random() * 1.1,
      (Math.random() - 0.5) * 1.6,
      0.45,
      0.38,
      0.45,
      [color[0], color[1], color[2], 0.85],
      0.55,
      0.4,
    );
  }

  /** A puff of smoke at the end of its life, for `stepReverse` to draw back to where it came from. */
  public spawnDamageSmokeEnd(x: number, y: number, z: number, healthRatio: number): void {
    const p = this.particles[this.writeCursor];
    this.spawnDamageSmoke(x, y, z, healthRatio);
    p.age = p.life;
    p.pos.x += p.vel.x * p.life;
    p.pos.y += (p.vel.y + (p.gravity * p.life) / 2) * p.life;
    p.pos.z += p.vel.z * p.life;
    p.vel.y += p.gravity * p.life;
  }

  public spawnDamageSmoke(x: number, y: number, z: number, healthRatio: number): void {
    const shade = healthRatio < 0.25 ? 0.16 : healthRatio < 0.5 ? 0.35 : 0.68;
    this.spawn(
      x + (Math.random() - 0.5) * 0.4,
      y + 0.45,
      z + (Math.random() - 0.5) * 0.4,
      (Math.random() - 0.5) * 1.1,
      2.4 + Math.random() * 1.8,
      (Math.random() - 0.5) * 1.1,
      0.48,
      0.48,
      0.48,
      [shade, shade, shade, 0.9],
      DAMAGE_SMOKE_SEC,
      0.5,
    );
  }

  public spawnSparks(x: number, y: number, z: number, count = 8): void {
    for (let i = 0; i < count; i++) {
      this.spawn(
        x,
        y + 0.4,
        z,
        (Math.random() - 0.5) * 14,
        3 + Math.random() * 7,
        (Math.random() - 0.5) * 14,
        0.16,
        0.16,
        0.16,
        [1.0, 0.82, 0.22, 1],
        0.35,
        -20,
      );
    }
  }

  public spawnWaterSpray(x: number, y: number, z: number, vx: number, vz: number): void {
    this.spawn(
      x + (Math.random() - 0.5) * 0.35,
      y + 0.12,
      z + (Math.random() - 0.5) * 0.35,
      vx * 0.15 + (Math.random() - 0.5) * 2.4,
      1.6 + Math.random() * 1.8,
      vz * 0.15 + (Math.random() - 0.5) * 2.4,
      0.38,
      0.34,
      0.38,
      [0.72, 0.82, 0.94, 0.55],
      0.42,
      -5.5,
    );
  }

  public spawnDirtPlume(x: number, y: number, z: number, vx: number, vz: number): void {
    this.spawn(
      x + (Math.random() - 0.5) * 0.4,
      y + 0.14,
      z + (Math.random() - 0.5) * 0.4,
      vx * 0.12 + (Math.random() - 0.5) * 3.0,
      1.5 + Math.random() * 1.9,
      vz * 0.12 + (Math.random() - 0.5) * 3.0,
      0.46,
      0.38,
      0.46,
      [0.58, 0.49, 0.36, 0.82],
      0.56,
      -4.2,
    );
  }

  public spawnSandPlume(x: number, y: number, z: number, vx: number, vz: number): void {
    this.spawn(
      x + (Math.random() - 0.5) * 0.45,
      y + 0.12,
      z + (Math.random() - 0.5) * 0.45,
      vx * 0.14 + (Math.random() - 0.5) * 3.4,
      1.3 + Math.random() * 1.7,
      vz * 0.14 + (Math.random() - 0.5) * 3.4,
      0.52,
      0.4,
      0.52,
      [0.84, 0.72, 0.48, 0.76],
      0.6,
      -3.4,
    );
  }

  public spawnGrassClods(x: number, y: number, z: number, vx: number, vz: number): void {
    this.spawn(
      x + (Math.random() - 0.5) * 0.36,
      y + 0.14,
      z + (Math.random() - 0.5) * 0.36,
      vx * 0.16 + (Math.random() - 0.5) * 3.2,
      2.2 + Math.random() * 2.2,
      vz * 0.16 + (Math.random() - 0.5) * 3.2,
      0.24,
      0.2,
      0.24,
      [0.32, 0.54, 0.24, 0.88],
      0.48,
      -12.0,
    );
  }

  public spawnWeatherAround(camX: number, camY: number, camZ: number, weather: WeatherMode): void {
    if (weather === 'clear' || weather === 'cloudy') return;

    const count = weather === 'rain' ? 11 : 4;
    for (let i = 0; i < count; i++) {
      const rx = camX + (Math.random() - 0.5) * 62;
      const rz = camZ + (Math.random() - 0.5) * 62;
      const ry = camY + 12 + Math.random() * 11;

      if (weather === 'rain') {
        this.spawn(rx, ry, rz, -3.2, -34, -1.2, 0.04, 1.85, 0.04, [0.76, 0.88, 1.0, 0.72], 0.55, 0);
      } else {
        this.spawn(
          rx,
          ry,
          rz,
          (Math.random() - 0.5) * 3.5,
          -5.5 - Math.random() * 2,
          (Math.random() - 0.5) * 3.5,
          0.18,
          0.18,
          0.18,
          [0.96, 0.98, 1.0, 0.9],
          2.2,
          0,
        );
      }
    }
  }

  public spawnSwapBurst(x: number, y: number, z: number, halfWidth: number, halfLength: number): void {
    const corners: readonly [number, number][] = [
      [-halfWidth, -halfLength * 0.7],
      [halfWidth, -halfLength * 0.7],
      [-halfWidth, halfLength * 0.7],
      [halfWidth, halfLength * 0.7],
    ];
    for (let c = 0; c < corners.length; c++) {
      const [ox, oz] = corners[c];
      for (let k = 0; k < 4; k++) {
        this.spawn(
          x + ox + (Math.random() - 0.5) * 0.45,
          y + 0.12 + Math.random() * 0.2,
          z + oz + (Math.random() - 0.5) * 0.45,
          ox * 1.4 + (Math.random() - 0.5) * 2.2,
          0.9 + Math.random() * 1.4,
          oz * 0.9 + (Math.random() - 0.5) * 2.2,
          0.42,
          0.35,
          0.42,
          [0.86, 0.92, 0.98, 0.78],
          0.52,
          0.3,
        );
      }
    }
  }

  public update(dt: number): InstancedMeshBatch {
    let count = 0;
    for (let i = 0; i < this.maxParticles; i++) {
      const p = this.particles[i];
      if (!p.active) continue;

      p.age += dt;
      if (p.age >= p.life || p.pos.y < -0.5) {
        p.active = false;
        continue;
      }

      p.vel.y += p.gravity * dt;
      p.pos.x += p.vel.x * dt;
      p.pos.y += p.vel.y * dt;
      p.pos.z += p.vel.z * dt;

      const fade = 1 - p.age / p.life;
      const grow = p.gravity >= 0 && p.scale.x > 0.3 ? 1 + (p.age / p.life) * 0.8 : 1;
      mat4.fromPositionQuatScale(this.tmpMat, p.pos, this.tmpQuat, {
        x: p.scale.x * grow * fade,
        y: p.scale.y * grow * fade,
        z: p.scale.z * grow * fade,
      });
      this.batch.data.set(this.tmpMat, count * 20);
      this.batch.data[count * 20 + 16] = p.tint[0];
      this.batch.data[count * 20 + 17] = p.tint[1];
      this.batch.data[count * 20 + 18] = p.tint[2];
      this.batch.data[count * 20 + 19] = p.tint[3];
      count++;
    }

    const rendererBatch = this.batch;
    rendererBatch.instanceCount = count;
    return rendererBatch;
  }

  /**
   * Rewinds active smoke/spark/spray particles backward cleanly during Time Rewind
   * without allocating new particle entries.
   */
  public stepReverse(dt: number): InstancedMeshBatch {
    let count = 0;
    for (let i = 0; i < this.maxParticles; i++) {
      const p = this.particles[i];
      if (!p.active) continue;

      p.age -= dt;
      if (p.age <= 0) {
        p.active = false;
        continue;
      }

      p.pos.x -= p.vel.x * dt;
      p.pos.y -= p.vel.y * dt;
      p.pos.z -= p.vel.z * dt;
      p.vel.y -= p.gravity * dt;

      const fade = Math.max(0, 1 - p.age / p.life);
      const grow = p.gravity >= 0 && p.scale.x > 0.3 ? 1 + (p.age / p.life) * 0.8 : 1;
      mat4.fromPositionQuatScale(this.tmpMat, p.pos, this.tmpQuat, {
        x: p.scale.x * grow * fade,
        y: p.scale.y * grow * fade,
        z: p.scale.z * grow * fade,
      });
      this.batch.data.set(this.tmpMat, count * 20);
      this.batch.data[count * 20 + 16] = p.tint[0];
      this.batch.data[count * 20 + 17] = p.tint[1];
      this.batch.data[count * 20 + 18] = p.tint[2];
      this.batch.data[count * 20 + 19] = p.tint[3];
      count++;
    }

    const rendererBatch = this.batch;
    rendererBatch.instanceCount = count;
    return rendererBatch;
  }

  public upload(renderer: WebGL2Renderer): InstancedMeshBatch {
    renderer.uploadInstancedBatch(this.batch, this.batch.instanceCount);
    return this.batch;
  }
}
