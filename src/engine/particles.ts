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

export class ParticleSystem {
  private readonly particles: Particle[] = [];
  private readonly maxParticles: number;
  public readonly batch: InstancedMeshBatch;
  private readonly tmpMat = mat4.create();
  private readonly tmpQuat = quat.identity();
  private writeCursor = 0;

  constructor(renderer: WebGL2Renderer, whiteTexture: WebGLTexture, maxParticles = 240) {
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
      0.75,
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

  public spawnWeatherAround(camX: number, camY: number, camZ: number, weather: WeatherMode): void {
    if (weather === 'clear' || weather === 'cloudy') return;

    const count = weather === 'rain' ? 5 : 3;
    for (let i = 0; i < count; i++) {
      const rx = camX + (Math.random() - 0.5) * 58;
      const rz = camZ + (Math.random() - 0.5) * 58;
      const ry = camY + 12 + Math.random() * 10;

      if (weather === 'rain') {
        this.spawn(rx, ry, rz, -2.5, -28, 0, 0.05, 1.15, 0.05, [0.72, 0.86, 1.0, 0.8], 0.65, 0);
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

  public upload(renderer: WebGL2Renderer): InstancedMeshBatch {
    renderer.uploadInstancedBatch(this.batch, this.batch.instanceCount);
    return this.batch;
  }
}
