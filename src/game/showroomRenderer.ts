import { VehicleRigSpec } from '@metro/content';
import { mat4, quat, vec3 } from '@metro/sim/engine/math';
import { restRideHeight } from '@metro/sim/engine/physics';
import { hexToRgb, VehicleArchetypeSpec } from '@metro/sim/game/vehicles';
import { buildModularVehicleRig, mergeChassisAndKits } from '../engine/modularVehicleRig';
import { createBuilder, createCylinderMesh, MeshData, RGB } from '../engine/mesh';
import { RimFinish, RimSpokeCount, wheelLayoutOf } from '../engine/vehicleMesh';

interface ShowroomGPUMesh {
  vao: WebGLVertexArrayObject;
  posBuf: WebGLBuffer;
  normBuf: WebGLBuffer;
  colBuf: WebGLBuffer;
  idxBuf: WebGLBuffer;
  indexCount: number;
}

const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aColor;

uniform mat4 uModel;
uniform mat4 uViewProj;

out vec3 vNormal;
out vec3 vColor;
out vec3 vWorldPos;

void main() {
  vec4 wp = uModel * vec4(aPosition, 1.0);
  vWorldPos = wp.xyz;
  vNormal = normalize(mat3(uModel) * aNormal);
  vColor = aColor;
  gl_Position = uViewProj * wp;
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vColor;
in vec3 vWorldPos;

uniform vec3 uCamPos;
uniform vec3 uTint;
uniform float uAlpha;
uniform float uEmissive;

out vec4 fragColor;

void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(uCamPos - vWorldPos);
  // Overhead warehouse spotlights + cool cyan rim light for clean garage contrast.
  vec3 keyDir = normalize(vec3(0.42, 0.9, 0.36));
  vec3 rimDir = normalize(vec3(-0.72, 0.48, -0.58));
  float key = max(dot(n, keyDir), 0.0);
  float rim = max(dot(n, rimDir), 0.0);
  vec3 h = normalize(keyDir + v);
  float spec = pow(max(dot(n, h), 0.0), 36.0);
  float fresnel = pow(1.0 - max(dot(n, v), 0.0), 3.0);

  vec3 ambient = mix(vec3(0.11, 0.14, 0.19), vec3(0.24, 0.29, 0.37), n.y * 0.5 + 0.5);
  vec3 col = vColor * uTint * (ambient + vec3(1.0, 0.96, 0.9) * key * 0.96 + vec3(0.18, 0.72, 0.98) * rim * 0.42);
  col += vec3(0.92, 0.97, 1.0) * (spec * 0.32 + fresnel * 0.15);
  col += vColor * uTint * uEmissive;
  fragColor = vec4(col, uAlpha);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type);
  if (!s) throw new Error('Unable to create showroom shader');
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const msg = gl.getShaderInfoLog(s) ?? 'shader compile error';
    gl.deleteShader(s);
    throw new Error(msg);
  }
  return s;
}

function uploadMesh(gl: WebGL2RenderingContext, data: MeshData): ShowroomGPUMesh {
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);

  const posBuf = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
  gl.bufferData(gl.ARRAY_BUFFER, data.positions, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

  const normBuf = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
  gl.bufferData(gl.ARRAY_BUFFER, data.normals, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

  const colBuf = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
  gl.bufferData(gl.ARRAY_BUFFER, data.colors, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);

  const idxBuf = gl.createBuffer()!;
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.STATIC_DRAW);

  gl.bindVertexArray(null);
  return { vao, posBuf, normBuf, colBuf, idxBuf, indexCount: data.indices.length };
}

function deleteMesh(gl: WebGL2RenderingContext, mesh: ShowroomGPUMesh | null): void {
  if (!mesh) return;
  gl.deleteVertexArray(mesh.vao);
  gl.deleteBuffer(mesh.posBuf);
  gl.deleteBuffer(mesh.normBuf);
  gl.deleteBuffer(mesh.colBuf);
  gl.deleteBuffer(mesh.idxBuf);
}

/** Glossy warehouse concrete slab with tiled grid markings so floor reflections read crisply. */
function buildWarehouseFloorMesh(): MeshData {
  const b = createBuilder();
  const baseA: RGB = [0.068, 0.082, 0.108];
  const baseB: RGB = [0.082, 0.098, 0.128];
  const tileSize = 3.2;
  const halfGrid = 5;
  for (let gx = -halfGrid; gx < halfGrid; gx++) {
    for (let gz = -halfGrid; gz < halfGrid; gz++) {
      const x0 = gx * tileSize;
      const x1 = x0 + tileSize;
      const z0 = gz * tileSize;
      const z1 = z0 + tileSize;
      const distSq = (gx + 0.5) ** 2 + (gz + 0.5) ** 2;
      const shade = distSq < 6 ? 1.16 : Math.max(0.58, 1.05 - Math.sqrt(distSq) * 0.08);
      const base = (gx + gz) % 2 === 0 ? baseA : baseB;
      const col: RGB = [base[0] * shade, base[1] * shade, base[2] * shade];
      b.addQuad(
        { x: x0, y: 0, z: z1 },
        { x: x1, y: 0, z: z1 },
        { x: x1, y: 0, z: z0 },
        { x: x0, y: 0, z: z0 },
        { x: 0, y: 1, z: 0 },
        col,
      );
    }
  }
  return b.build();
}

/** The turntable's lit edge: a flat band with nothing inside it, so the floor and the car's reflection stay visible. */
export function buildTurntableRing(innerR: number, outerR: number, color: RGB, segments = 64): MeshData {
  const b = createBuilder();
  const at = (r: number, i: number) => {
    const a = (i / segments) * Math.PI * 2;
    return { x: Math.cos(a) * r, y: 0, z: Math.sin(a) * r };
  };
  for (let i = 0; i < segments; i++) {
    b.addQuad(at(innerR, i), at(innerR, i + 1), at(outerR, i + 1), at(outerR, i), { x: 0, y: 1, z: 0 }, color);
  }
  return b.build();
}

/** Industrial warehouse bays: perimeter columns, concrete dado walls, overhead steel trusses, and lamp housings. */
function buildWarehouseBayMesh(): MeshData {
  const b = createBuilder();
  const wallDark: RGB = [0.055, 0.068, 0.092];
  const wallMid: RGB = [0.085, 0.102, 0.132];
  const steel: RGB = [0.16, 0.19, 0.24];
  const steelBright: RGB = [0.24, 0.28, 0.34];
  const lampBody: RGB = [0.11, 0.13, 0.16];
  const lampGlow: RGB = [0.85, 0.96, 1.0];

  const bayR = 14.2;
  const wallH = 6.2;
  // Four enclosing warehouse bay walls with recessed dark upper siding & concrete lower kickwall
  for (const s of [-1, 1]) {
    b.addSubBox(0, wallH * 0.5, s * bayR, bayR * 2, wallH, 0.3, wallDark, wallDark);
    b.addSubBox(0, 0.75, s * (bayR - 0.12), bayR * 2, 1.5, 0.14, wallMid, wallMid);
    b.addSubBox(s * bayR, wallH * 0.5, 0, 0.3, wallH, bayR * 2, wallDark, wallDark);
    b.addSubBox(s * (bayR - 0.12), 0.75, 0, 0.14, 1.5, bayR * 2, wallMid, wallMid);
  }

  // Structural H-columns along bay walls + overhead steel trusses spanning the ceiling
  for (const z of [-9.5, -3.2, 3.2, 9.5]) {
    for (const sx of [-1, 1]) {
      b.addSubBox(sx * (bayR - 0.32), wallH * 0.5, z, 0.42, wallH, 0.42, steel, steelBright);
    }
    // Main horizontal bottom & top truss chords
    b.addSubBox(0, 5.45, z, bayR * 2 - 0.4, 0.16, 0.18, steel, steelBright);
    b.addSubBox(0, 6.08, z, bayR * 2 - 0.4, 0.16, 0.18, steel, steelBright);
    // Vertical truss web posts
    for (let x = -11.2; x <= 11.2; x += 2.8) {
      b.addSubBox(x, 5.76, z, 0.1, 0.54, 0.1, steelBright, steel);
    }
  }
  // Longitudinal purlins
  for (const x of [-8.4, -4.2, 0, 4.2, 8.4]) {
    b.addSubBox(x, 6.18, 0, 0.14, 0.14, bayR * 2, steel, steel);
  }

  // 4 Overhead spotlight cans positioned around the turntable
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const lx = sx * 3.8;
      const lz = sz * 3.8;
      b.addSubBox(lx, 5.26, lz, 0.48, 0.34, 0.48, lampBody, lampBody);
      b.addSubBox(lx, 5.08, lz, 0.34, 0.04, 0.34, lampGlow, lampGlow, lampGlow, lampGlow);
    }
  }

  return b.build();
}

/**
 * Self-contained 3D WebGL2 Warehouse Showroom renderer for the full-screen Garage bay.
 * Renders steel trusses, ceiling spotlights with light cones, a cyan-ringed turntable,
 * glossy floor planar reflection, suspension bounce animation, racing stripes, and 5/7/10-spoke rims.
 */
export class ShowroomRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly uModel: WebGLUniformLocation | null;
  private readonly uViewProj: WebGLUniformLocation | null;
  private readonly uCamPos: WebGLUniformLocation | null;
  private readonly uTint: WebGLUniformLocation | null;
  private readonly uAlpha: WebGLUniformLocation | null;
  private readonly uEmissive: WebGLUniformLocation | null;

  private readonly floorMesh: ShowroomGPUMesh;
  private readonly bayMesh: ShowroomGPUMesh;
  private readonly coneMesh: ShowroomGPUMesh;
  private readonly plinthMesh: ShowroomGPUMesh;
  private readonly ringMesh: ShowroomGPUMesh;
  private bodyMesh: ShowroomGPUMesh | null = null;
  private wheelMesh: ShowroomGPUMesh | null = null;
  private rotorMesh: ShowroomGPUMesh | null = null;
  private caliperMesh: ShowroomGPUMesh | null = null;
  private suspensionMesh: ShowroomGPUMesh | null = null;

  private currentKey = '';
  private currentSpecId = '';
  private spec: VehicleArchetypeSpec | null = null;
  private rideHeightOffset = 0;

  private bounceY = 0;
  private bounceVel = 0;
  private bouncePitch = 0;

  public yawRad = 0.68;
  public pitchRad = 0.2;
  public autoSpin = true;

  private readonly view = mat4.create();
  private readonly proj = mat4.create();
  private readonly viewProj = mat4.create();
  private readonly model = mat4.create();
  private readonly tmpPos = vec3.create();
  private readonly tmpScale = vec3.create(1, 1, 1);
  private readonly tmpQuat = quat.identity();
  private readonly pitchAxis = vec3.create(1, 0, 0);

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) ?? 'showroom program link error');
    }
    this.program = prog;
    this.uModel = gl.getUniformLocation(prog, 'uModel');
    this.uViewProj = gl.getUniformLocation(prog, 'uViewProj');
    this.uCamPos = gl.getUniformLocation(prog, 'uCamPos');
    this.uTint = gl.getUniformLocation(prog, 'uTint');
    this.uAlpha = gl.getUniformLocation(prog, 'uAlpha');
    this.uEmissive = gl.getUniformLocation(prog, 'uEmissive');

    this.floorMesh = uploadMesh(gl, buildWarehouseFloorMesh());
    this.bayMesh = uploadMesh(gl, buildWarehouseBayMesh());
    this.coneMesh = uploadMesh(gl, createCylinderMesh(0.2, 2.35, 5.1, 18, [0.5, 0.86, 1.0], [0.16, 0.52, 0.85]));
    this.plinthMesh = uploadMesh(gl, createCylinderMesh(3.48, 3.66, 0.2, 48, [0.1, 0.13, 0.17], [0.06, 0.08, 0.11]));
    this.ringMesh = uploadMesh(gl, buildTurntableRing(3.62, 3.74, [0.06, 0.86, 0.98]));

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
  }

  public triggerBounce(impulse = -0.82): void {
    this.bounceVel = impulse;
  }

  public setVehicle(
    spec: VehicleArchetypeSpec,
    paintHex: string | null,
    rimFinish: RimFinish,
    rimSpokes: RimSpokeCount,
    hasStripes: boolean,
    rideHeightOffset: number,
    kitOverrides?: Partial<NonNullable<VehicleRigSpec['kits']>>,
  ): void {
    if (this.currentSpecId && this.currentSpecId !== spec.id) {
      this.triggerBounce(-0.88);
    }
    this.currentSpecId = spec.id;
    this.spec = spec;
    this.rideHeightOffset = rideHeightOffset;
    const kitKey = kitOverrides ? `${kitOverrides.frontBumper ?? ''}:${kitOverrides.rearBumper ?? ''}:${kitOverrides.spoiler ?? ''}:${kitOverrides.hood ?? ''}` : '';
    const key = `${spec.id}|${paintHex ?? 'stock'}|${rimFinish}|${rimSpokes}|${hasStripes ? 1 : 0}|${kitKey}`;
    if (key === this.currentKey) return;
    this.currentKey = key;

    deleteMesh(this.gl, this.bodyMesh);
    deleteMesh(this.gl, this.wheelMesh);
    deleteMesh(this.gl, this.rotorMesh);
    deleteMesh(this.gl, this.caliperMesh);
    deleteMesh(this.gl, this.suspensionMesh);

    const color = paintHex ? hexToRgb(paintHex) : spec.primaryColor;
    const rig = buildModularVehicleRig(spec, {
      primaryColor: color,
      hasStripes,
      rimFinish,
      rimSpokes,
      kitOverrides,
    });
    this.bodyMesh = uploadMesh(this.gl, mergeChassisAndKits(rig));
    this.wheelMesh = uploadMesh(this.gl, rig.wheels[0].tireAndRim);
    this.rotorMesh = uploadMesh(this.gl, rig.wheels[0].brakeRotor);
    this.caliperMesh = uploadMesh(this.gl, rig.wheels[0].brakeCaliper);
    this.suspensionMesh = uploadMesh(this.gl, rig.wheels[0].suspensionArm);
  }

  public render(dt: number, locked: boolean): void {
    const gl = this.gl;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(1, Math.floor((this.canvas.clientWidth || 640) * dpr));
    const ch = Math.max(1, Math.floor((this.canvas.clientHeight || 360) * dpr));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }

    if (this.autoSpin) {
      this.yawRad += dt * 0.42;
    }

    // Spring-damper suspension bounce physics for car drop-in, ride tuning, and repair feedback.
    const k = 115;
    const c = 11;
    const accel = -k * this.bounceY - c * this.bounceVel;
    this.bounceVel += accel * dt;
    this.bounceY += this.bounceVel * dt;
    if (Math.abs(this.bounceY) < 0.0004 && Math.abs(this.bounceVel) < 0.002) {
      this.bounceY = 0;
      this.bounceVel = 0;
    }
    this.bouncePitch = this.bounceY * 0.14;

    gl.viewport(0, 0, cw, ch);
    gl.clearColor(0.03, 0.045, 0.072, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    if (!this.spec || !this.bodyMesh || !this.wheelMesh) return;

    const span = Math.max(4.4, this.spec.halfLength * 2.15);
    const dist = span * 1.18;
    const camX = Math.sin(this.yawRad) * Math.cos(this.pitchRad) * dist;
    const camY = Math.sin(this.pitchRad) * dist + 0.68;
    const camZ = Math.cos(this.yawRad) * Math.cos(this.pitchRad) * dist;

    mat4.perspective(this.proj, (42 * Math.PI) / 180, cw / ch, 0.2, 65);
    mat4.lookAt(this.view, { x: camX, y: camY, z: camZ }, { x: 0, y: 0.64, z: 0 }, { x: 0, y: 1, z: 0 });
    mat4.multiply(this.viewProj, this.proj, this.view);

    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uViewProj, false, this.viewProj);
    gl.uniform3f(this.uCamPos, camX, camY, camZ);

    const draw = (
      mesh: ShowroomGPUMesh,
      x: number,
      y: number,
      z: number,
      tint: [number, number, number],
      alpha = 1,
      emissive = 0,
    ) => {
      vec3.set(this.tmpPos, x, y, z);
      mat4.fromPositionQuatScale(this.model, this.tmpPos, this.tmpQuat, this.tmpScale);
      gl.uniformMatrix4fv(this.uModel, false, this.model);
      gl.uniform3f(this.uTint, tint[0], tint[1], tint[2]);
      gl.uniform1f(this.uAlpha, alpha);
      gl.uniform1f(this.uEmissive, emissive);
      gl.bindVertexArray(mesh.vao);
      gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_SHORT, 0);
    };

    const carTint: [number, number, number] = locked ? [0.4, 0.44, 0.5] : [1, 1, 1];
    const bodyY = restRideHeight(this.spec) + this.rideHeightOffset + this.bounceY;
    const wheelY = this.spec.wheelRadius;
    const { trackX } = wheelLayoutOf(this.spec);
    const wheels: ReadonlyArray<[number, number]> = [
      [-trackX, this.spec.wheelBaseFrontZ],
      [trackX, this.spec.wheelBaseFrontZ],
      [-trackX, this.spec.wheelBaseRearZ],
      [trackX, this.spec.wheelBaseRearZ],
    ];
    const plinthScale = Math.max(1, this.spec.halfLength / 2.2);

    // Pass 1: Inverted planar car reflection under y = 0
    gl.cullFace(gl.FRONT);
    vec3.set(this.tmpScale, 1, -1, 1);
    quat.fromAxisAngle(this.tmpQuat, this.pitchAxis, -this.bouncePitch);
    draw(this.bodyMesh, 0, -bodyY, 0, [carTint[0] * 0.45, carTint[1] * 0.5, carTint[2] * 0.58]);
    quat.setIdentity(this.tmpQuat);
    for (const [wx, wz] of wheels) {
      draw(this.wheelMesh, wx, -wheelY, wz, [carTint[0] * 0.45, carTint[1] * 0.5, carTint[2] * 0.58]);
    }
    vec3.set(this.tmpScale, 1, 1, 1);
    gl.cullFace(gl.BACK);

    // Pass 2: Glossy warehouse floor + turntable surface blended over reflection
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.depthFunc(gl.ALWAYS);
    draw(this.floorMesh, 0, -0.004, 0, [1, 1, 1], 0.8);
    vec3.set(this.tmpScale, plinthScale, 1, plinthScale);
    draw(this.plinthMesh, 0, -0.105, 0, [1, 1, 1], 0.72);
    vec3.set(this.tmpScale, 1, 1, 1);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.clear(gl.DEPTH_BUFFER_BIT);

    // Pass 3: Warehouse structure, cyan turntable ring, real car body & 4 wheels
    draw(this.bayMesh, 0, 0, 0, [1, 1, 1], 1, 0);
    vec3.set(this.tmpScale, plinthScale, 1, plinthScale);
    draw(
      this.ringMesh,
      0,
      0.012,
      0,
      locked ? [0.35, 0.4, 0.48] : [1, 1, 1],
      1,
      locked ? 0.08 : 0.72,
    );
    vec3.set(this.tmpScale, 1, 1, 1);

    quat.fromAxisAngle(this.tmpQuat, this.pitchAxis, this.bouncePitch);
    draw(this.bodyMesh, 0, bodyY, 0, carTint);
    for (const [wx, wz] of wheels) {
      if (wx < 0) quat.fromAxisAngle(this.tmpQuat, { x: 0, y: 1, z: 0 }, Math.PI);
      else quat.setIdentity(this.tmpQuat);
      draw(this.wheelMesh, wx, wheelY, wz, carTint);
      if (this.rotorMesh) draw(this.rotorMesh, wx, wheelY, wz, carTint);
      if (this.caliperMesh) draw(this.caliperMesh, wx, wheelY, wz, carTint);
      if (this.suspensionMesh) draw(this.suspensionMesh, wx, wheelY, wz, carTint);
    }
    quat.setIdentity(this.tmpQuat);

    // Pass 4: Overhead ceiling spotlight light cones
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        draw(this.coneMesh, sx * 3.8, 2.52, sz * 3.8, [0.7, 0.92, 1.0], 0.075, 0.8);
      }
    }
    gl.enable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  public dispose(): void {
    deleteMesh(this.gl, this.floorMesh);
    deleteMesh(this.gl, this.bayMesh);
    deleteMesh(this.gl, this.coneMesh);
    deleteMesh(this.gl, this.plinthMesh);
    deleteMesh(this.gl, this.ringMesh);
    deleteMesh(this.gl, this.bodyMesh);
    deleteMesh(this.gl, this.wheelMesh);
    deleteMesh(this.gl, this.rotorMesh);
    deleteMesh(this.gl, this.caliperMesh);
    deleteMesh(this.gl, this.suspensionMesh);
    this.gl.deleteProgram(this.program);
  }
}
