import { BodyStyle, DCC_VEHICLE_NODE_NAMES, ModularPartSlot } from '@metro/content';
import { LampKind, lampKindOf } from './lampKinds';
import { computeBoundingRadius, MeshData, mergeMeshes, RGB } from './mesh';
import { generateLodChain, generateSimplifiedCollider } from './lodGenerator';
import { ModularVehicleRig } from './modularVehicleRig';

/** Minimal glTF 2.0 JSON structures needed for Maya / 3ds Max / Blender modular asset ingestion. */
export interface GltfJson {
  asset: { version: string; generator?: string };
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
  nodes?: Array<{
    name?: string;
    mesh?: number;
    translation?: [number, number, number];
    rotation?: [number, number, number, number];
    scale?: [number, number, number];
    children?: number[];
  }>;
  meshes?: Array<{
    name?: string;
    primitives: Array<{
      attributes: Record<string, number>;
      indices?: number;
      material?: number;
      mode?: number;
    }>;
  }>;
  materials?: Array<{
    name?: string;
    pbrMetallicRoughness?: {
      baseColorFactor?: [number, number, number, number];
      metallicFactor?: number;
      roughnessFactor?: number;
    };
  }>;
  accessors?: Array<{
    bufferView?: number;
    byteOffset?: number;
    componentType: number;
    count: number;
    type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4';
  }>;
  bufferViews?: Array<{
    buffer: number;
    byteOffset?: number;
    byteLength: number;
    byteStride?: number;
  }>;
  buffers?: Array<{
    uri?: string;
    byteLength: number;
  }>;
}

export interface ParsedGltfNodeMesh {
  name: string;
  slot?: ModularPartSlot;
  /** The lamp it is, by its own name or its material's (`lampKindOf`). */
  lamp: LampKind;
  mesh: MeshData;
  baseColor: RGB;
  metallic: number;
  roughness: number;
}

export interface ParsedGltfScene {
  generator: string;
  nodes: ParsedGltfNodeMesh[];
}

const COMPONENT_SIZES: Record<number, number> = {
  5120: 1, // BYTE
  5121: 1, // UNSIGNED_BYTE
  5122: 2, // SHORT
  5123: 2, // UNSIGNED_SHORT
  5125: 4, // UNSIGNED_INT
  5126: 4, // FLOAT
};

const TYPE_COUNTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
};

function decodeDataUri(uri: string): Uint8Array {
  const comma = uri.indexOf(',');
  if (comma < 0) throw new Error('Invalid glTF data URI');
  const meta = uri.slice(0, comma);
  const payload = uri.slice(comma + 1);
  if (meta.endsWith(';base64')) {
    const bin = atob(payload);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new TextEncoder().encode(decodeURIComponent(payload));
}

function readAccessorFloats(
  gltf: GltfJson,
  buffers: readonly Uint8Array[],
  accessorIdx: number,
  expectedComponents: number,
): Float32Array {
  const acc = gltf.accessors?.[accessorIdx];
  if (!acc || acc.bufferView === undefined) return new Float32Array(0);
  const bv = gltf.bufferViews?.[acc.bufferView];
  if (!bv) return new Float32Array(0);
  const buf = buffers[bv.buffer];
  if (!buf) return new Float32Array(0);

  const compCount = TYPE_COUNTS[acc.type] ?? expectedComponents;
  const compSize = COMPONENT_SIZES[acc.componentType] ?? 4;
  const stride = bv.byteStride && bv.byteStride > 0 ? bv.byteStride : compCount * compSize;
  const start = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out = new Float32Array(acc.count * expectedComponents);

  for (let i = 0; i < acc.count; i++) {
    const row = start + i * stride;
    for (let c = 0; c < Math.min(compCount, expectedComponents); c++) {
      const off = row + c * compSize;
      let val = 0;
      switch (acc.componentType) {
        case 5126: val = view.getFloat32(off, true); break;
        case 5121: val = view.getUint8(off) / 255; break;
        case 5123: val = view.getUint16(off, true) / 65535; break;
        case 5120: val = Math.max(-1, view.getInt8(off) / 127); break;
        case 5122: val = Math.max(-1, view.getInt16(off, true) / 32767); break;
        default: val = view.getFloat32(off, true);
      }
      out[i * expectedComponents + c] = val;
    }
  }
  return out;
}

function readIndices(gltf: GltfJson, buffers: readonly Uint8Array[], accessorIdx: number | undefined, vertexCount: number): Uint16Array {
  if (accessorIdx === undefined) {
    const seq = new Uint16Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) seq[i] = i;
    return seq;
  }
  const acc = gltf.accessors?.[accessorIdx];
  if (!acc || acc.bufferView === undefined) return new Uint16Array(0);
  const bv = gltf.bufferViews?.[acc.bufferView];
  if (!bv) return new Uint16Array(0);
  const buf = buffers[bv.buffer];
  if (!buf) return new Uint16Array(0);
  const start = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out = new Uint16Array(acc.count);
  const compSize = COMPONENT_SIZES[acc.componentType] ?? 2;
  const stride = bv.byteStride && bv.byteStride > 0 ? bv.byteStride : compSize;
  for (let i = 0; i < acc.count; i++) {
    const off = start + i * stride;
    if (acc.componentType === 5121) out[i] = view.getUint8(off);
    else if (acc.componentType === 5123) out[i] = view.getUint16(off, true);
    else out[i] = Math.min(65535, view.getUint32(off, true));
  }
  return out;
}

function matchDccSlot(nodeName: string): ModularPartSlot | undefined {
  const lower = nodeName.toLowerCase();
  for (const [slot, aliases] of Object.entries(DCC_VEHICLE_NODE_NAMES) as [ModularPartSlot, readonly string[]][]) {
    if (aliases.some((alias) => lower === alias || lower.startsWith(`${alias}_`) || lower.includes(alias))) {
      return slot;
    }
  }
  return undefined;
}

/** Parses a binary `.glb` buffer into its JSON manifest and binary chunk. */
export function unpackGlb(bytes: ArrayBuffer | Uint8Array): { gltf: GltfJson; binChunk: Uint8Array } {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.byteLength < 20) throw new Error('GLB too short');
  const magic = view.getUint32(0, true);
  if (magic !== 0x46546c67) throw new Error('Invalid GLB magic header');
  const version = view.getUint32(4, true);
  if (version !== 2) throw new Error(`Unsupported GLB version ${version}`);

  let offset = 12;
  let gltf: GltfJson | null = null;
  let binChunk: Uint8Array = new Uint8Array(0);
  while (offset + 8 <= u8.byteLength) {
    const chunkLen = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const slice = u8.subarray(offset + 8, offset + 8 + chunkLen);
    if (chunkType === 0x4e4f534a) {
      gltf = JSON.parse(new TextDecoder().decode(slice)) as GltfJson;
    } else if (chunkType === 0x004e4942) {
      binChunk = slice;
    }
    offset += 8 + chunkLen;
  }
  if (!gltf) throw new Error('GLB missing JSON chunk');
  return { gltf, binChunk };
}

/** Parses a glTF 2.0 JSON document (plus optional GLB binary chunk or external buffers) into engine `MeshData` parts. */
export function parseGltfJson(gltf: GltfJson, binChunk?: Uint8Array): ParsedGltfScene {
  const buffers: Uint8Array[] = (gltf.buffers ?? []).map((b, idx) => {
    if (b.uri && b.uri.startsWith('data:')) return decodeDataUri(b.uri);
    if (idx === 0 && binChunk) return binChunk;
    return new Uint8Array(b.byteLength);
  });

  const nodes: ParsedGltfNodeMesh[] = [];
  for (const node of gltf.nodes ?? []) {
    if (node.mesh === undefined) continue;
    const meshDef = gltf.meshes?.[node.mesh];
    if (!meshDef || meshDef.primitives.length === 0) continue;
    const prim = meshDef.primitives[0];
    const positions = readAccessorFloats(gltf, buffers, prim.attributes.POSITION, 3);
    if (positions.length === 0) continue;

    const vertCount = positions.length / 3;
    let normals = prim.attributes.NORMAL !== undefined
      ? readAccessorFloats(gltf, buffers, prim.attributes.NORMAL, 3)
      : new Float32Array(vertCount * 3);
    if (normals.length !== positions.length) {
      normals = new Float32Array(vertCount * 3);
      for (let i = 0; i < vertCount; i++) normals[i * 3 + 1] = 1;
    }

    const uvs = prim.attributes.TEXCOORD_0 !== undefined
      ? readAccessorFloats(gltf, buffers, prim.attributes.TEXCOORD_0, 2)
      : new Float32Array(vertCount * 2);

    const mat = prim.material !== undefined ? gltf.materials?.[prim.material]?.pbrMetallicRoughness : undefined;
    const baseFactor = mat?.baseColorFactor ?? [1, 1, 1, 1];
    const baseColor: RGB = [baseFactor[0], baseFactor[1], baseFactor[2]];

    let colors: Float32Array;
    if (prim.attributes.COLOR_0 !== undefined) {
      const rawCol = readAccessorFloats(gltf, buffers, prim.attributes.COLOR_0, 3);
      colors = rawCol.length === vertCount * 3 ? rawCol : new Float32Array(vertCount * 3);
    } else {
      colors = new Float32Array(vertCount * 3);
      for (let i = 0; i < vertCount; i++) {
        colors[i * 3] = baseColor[0];
        colors[i * 3 + 1] = baseColor[1];
        colors[i * 3 + 2] = baseColor[2];
      }
    }

    const indices = readIndices(gltf, buffers, prim.indices, vertCount);
    const tx = node.translation?.[0] ?? 0;
    const ty = node.translation?.[1] ?? 0;
    const tz = node.translation?.[2] ?? 0;
    if (tx !== 0 || ty !== 0 || tz !== 0) {
      for (let i = 0; i < vertCount; i++) {
        positions[i * 3] += tx;
        positions[i * 3 + 1] += ty;
        positions[i * 3 + 2] += tz;
      }
    }

    const meshName = node.name ?? meshDef.name ?? `node_${nodes.length}`;
    const materialName = prim.material !== undefined ? (gltf.materials?.[prim.material]?.name ?? '') : '';
    const lamp = lampKindOf(meshName) || lampKindOf(materialName);
    nodes.push({
      name: meshName,
      ...(lamp ? {} : { slot: matchDccSlot(meshName) }),
      lamp,
      mesh: {
        positions,
        normals,
        uvs,
        colors,
        ...(lamp ? { lamps: new Float32Array(vertCount).fill(lamp) } : {}),
        indices,
        boundingRadius: computeBoundingRadius(positions),
      },
      baseColor,
      metallic: mat?.metallicFactor ?? 0.2,
      roughness: mat?.roughnessFactor ?? 0.5,
    });
  }

  return {
    generator: gltf.asset.generator ?? 'glTF 2.0',
    nodes,
  };
}

export function parseGlb(bytes: ArrayBuffer | Uint8Array): ParsedGltfScene {
  const { gltf, binChunk } = unpackGlb(bytes);
  return parseGltfJson(gltf, binChunk);
}

/**
 * Promotes a parsed glTF scene into a `ModularVehicleRig`, using procedural
 * fallback geometry for any optional sub-meshes omitted in the external export.
 */
export function buildRigFromGltfScene(
  vehicleId: string,
  bodyStyle: BodyStyle,
  parsed: ParsedGltfScene,
  fallbackRig: ModularVehicleRig,
): ModularVehicleRig {
  const findSlot = (slot: ModularPartSlot, prefix?: string): MeshData | undefined => {
    const match = parsed.nodes.find((n) => n.slot === slot && (!prefix || n.name.toLowerCase().includes(prefix)));
    return match?.mesh;
  };

  const body = findSlot('chassis_body') ?? parsed.nodes.find((n) => !n.lamp)?.mesh ?? fallbackRig.chassisBody;
  const lamps = parsed.nodes.filter((n) => n.lamp).map((n) => n.mesh);
  const chassisBody = lamps.length > 0 ? mergeMeshes([body, ...lamps].map((mesh) => ({ mesh, offset: { x: 0, y: 0, z: 0 } }))) : body;
  const interiorCockpit = findSlot('interior_cockpit') ?? fallbackRig.interiorCockpit;
  const suffixes = ['fl', 'fr', 'rl', 'rr'] as const;
  const wheels = fallbackRig.wheels.map((w, idx) => {
    const s = suffixes[idx];
    return {
      ...w,
      tireAndRim: findSlot('wheel_rim', s) ?? findSlot('tire', s) ?? w.tireAndRim,
      brakeRotor: findSlot('brake_rotor', s) ?? w.brakeRotor,
      brakeCaliper: findSlot('brake_caliper', s) ?? w.brakeCaliper,
      suspensionArm: findSlot('suspension_arm', s) ?? w.suspensionArm,
    };
  }) as unknown as ModularVehicleRig['wheels'];

  return {
    ...fallbackRig,
    vehicleId,
    bodyStyle,
    chassisBody,
    interiorCockpit,
    wheels,
    swappableParts: {
      frontBumper: {
        ...fallbackRig.swappableParts.frontBumper,
        mesh: findSlot('front_bumper') ?? fallbackRig.swappableParts.frontBumper.mesh,
      },
      rearBumper: {
        ...fallbackRig.swappableParts.rearBumper,
        mesh: findSlot('rear_bumper') ?? fallbackRig.swappableParts.rearBumper.mesh,
      },
      spoiler: {
        ...fallbackRig.swappableParts.spoiler,
        mesh: findSlot('spoiler') ?? fallbackRig.swappableParts.spoiler.mesh,
      },
      hood: {
        ...fallbackRig.swappableParts.hood,
        mesh: findSlot('hood') ?? fallbackRig.swappableParts.hood.mesh,
      },
    },
    lods: generateLodChain(chassisBody),
    simplifiedCollider: generateSimplifiedCollider(chassisBody),
  };
}

/**
 * Exports a `ModularVehicleRig` as a self-contained glTF 2.0 JSON document with
 * embedded base64 binary buffer, making procedural vehicles round-trippable to Blender/Maya.
 */
export function exportRigAsGltfJson(rig: ModularVehicleRig): GltfJson {
  const entries: Array<{ name: string; mesh: MeshData }> = [
    { name: 'chassis_body', mesh: rig.chassisBody },
    { name: 'interior_cockpit', mesh: rig.interiorCockpit },
    { name: 'bumper_front', mesh: rig.swappableParts.frontBumper.mesh },
    { name: 'bumper_rear', mesh: rig.swappableParts.rearBumper.mesh },
    { name: 'spoiler', mesh: rig.swappableParts.spoiler.mesh },
    { name: 'hood', mesh: rig.swappableParts.hood.mesh },
    { name: 'wheel_fl', mesh: rig.wheels[0].tireAndRim },
    { name: 'rotor_fl', mesh: rig.wheels[0].brakeRotor },
    { name: 'caliper_fl', mesh: rig.wheels[0].brakeCaliper },
    { name: 'susp_fl', mesh: rig.wheels[0].suspensionArm },
  ];

  let totalBytes = 0;
  for (const e of entries) {
    totalBytes += e.mesh.positions.byteLength + e.mesh.normals.byteLength + e.mesh.uvs.byteLength + e.mesh.indices.byteLength;
    totalBytes = (totalBytes + 3) & ~3;
  }
  const combined = new Uint8Array(totalBytes);
  const bufferViews: NonNullable<GltfJson['bufferViews']> = [];
  const accessors: NonNullable<GltfJson['accessors']> = [];
  const meshes: NonNullable<GltfJson['meshes']> = [];
  const nodes: NonNullable<GltfJson['nodes']> = [];

  let cursor = 0;
  const pushBytes = (src: ArrayBufferView): number => {
    const view = new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
    combined.set(view, cursor);
    const bvIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: cursor, byteLength: view.byteLength });
    cursor = (cursor + view.byteLength + 3) & ~3;
    return bvIdx;
  };

  for (const e of entries) {
    const posBv = pushBytes(e.mesh.positions);
    const posAcc = accessors.length;
    accessors.push({ bufferView: posBv, componentType: 5126, count: e.mesh.positions.length / 3, type: 'VEC3' });

    const normBv = pushBytes(e.mesh.normals);
    const normAcc = accessors.length;
    accessors.push({ bufferView: normBv, componentType: 5126, count: e.mesh.normals.length / 3, type: 'VEC3' });

    const uvBv = pushBytes(e.mesh.uvs);
    const uvAcc = accessors.length;
    accessors.push({ bufferView: uvBv, componentType: 5126, count: e.mesh.uvs.length / 2, type: 'VEC2' });

    const idxBv = pushBytes(e.mesh.indices);
    const idxAcc = accessors.length;
    accessors.push({ bufferView: idxBv, componentType: 5123, count: e.mesh.indices.length, type: 'SCALAR' });

    const meshIdx = meshes.length;
    meshes.push({
      name: e.name,
      primitives: [{ attributes: { POSITION: posAcc, NORMAL: normAcc, TEXCOORD_0: uvAcc }, indices: idxAcc }],
    });
    nodes.push({ name: e.name, mesh: meshIdx });
  }

  let binaryStr = '';
  for (let i = 0; i < combined.length; i++) binaryStr += String.fromCharCode(combined[i]);
  const uri = `data:application/octet-stream;base64,${btoa(binaryStr)}`;

  return {
    asset: { version: '2.0', generator: 'Metro Rush 99 Procedural DCC Rig Exporter' },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    accessors,
    bufferViews,
    buffers: [{ uri, byteLength: combined.byteLength }],
  };
}
