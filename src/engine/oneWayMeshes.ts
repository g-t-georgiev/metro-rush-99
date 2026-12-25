import { createBoxMesh, createFlatMesh, type MeshData, mergeMeshes, type RGB } from './mesh';

/* The painted arrow and the two signs of one-way roads (`game/oneWaySigns.ts` says where they go). */

const PAINT: RGB = [0.86, 0.88, 0.9];
const POST: RGB = [0.45, 0.47, 0.5];
const BLUE: RGB = [0.07, 0.2, 0.46];
const RED: RGB = [0.72, 0.06, 0.08];
const WHITE: RGB = [0.95, 0.95, 0.95];

/** An arrow lying flat, middle at the origin, pointing along -z. */
export function createArrowMesh(lengthM: number, widthM: number, color: RGB = PAINT): MeshData {
  const [h, w] = [lengthM / 2, widthM / 2];
  const neck = -h + lengthM * 0.42;
  const shaft = w * 0.3;
  const points: Array<[number, number]> = [[0, -h], [w, neck], [shaft, neck], [shaft, h], [-shaft, h], [-shaft, neck], [-w, neck]];
  return createFlatMesh(points, [0, 6, 1, 2, 5, 4, 2, 4, 3], 1, [0, 0], color);
}

/** A flat mesh stood up: its -z becomes up and its top looks along +z. */
function standUp(mesh: MeshData): MeshData {
  const positions = new Float32Array(mesh.positions.length);
  const normals = new Float32Array(mesh.normals.length);
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] = mesh.positions[i];
    positions[i + 1] = -mesh.positions[i + 2];
    positions[i + 2] = mesh.positions[i + 1];
    normals[i + 2] = 1;
  }
  return { ...mesh, positions, normals };
}

function signMesh(heightM: number, halfM: number, plateHeightM: number, plate: RGB, mark: MeshData): MeshData {
  const y = heightM - plateHeightM / 2;
  return mergeMeshes([
    { mesh: createBoxMesh(0.08, heightM, 0.08, POST), offset: { x: 0, y: heightM / 2, z: -0.07 } },
    { mesh: createBoxMesh(halfM * 2, plateHeightM, 0.04, plate), offset: { x: 0, y, z: 0 } },
    { mesh: mark, offset: { x: 0, y, z: 0.035 } },
  ]);
}

/** A blue plate with an arrow that points up: this way only. */
export function createOneWaySignMesh(heightM: number, halfM: number): MeshData {
  return signMesh(heightM, halfM, 0.95, BLUE, standUp(createArrowMesh(0.72, 0.44, WHITE)));
}

/** A red plate with a white bar across: no way in. */
export function createNoEntrySignMesh(heightM: number, halfM: number): MeshData {
  return signMesh(heightM, halfM, halfM * 2, RED, createBoxMesh(halfM * 1.4, 0.15, 0.02, WHITE));
}
