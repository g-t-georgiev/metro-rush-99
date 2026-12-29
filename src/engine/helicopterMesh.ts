import { LampKind } from './lampKinds';
import { createBuilder, MeshData, RGB } from './mesh';
import { addLamp } from './vehicleMesh';

/** Where the rotors turn, from the middle of the body. */
export const MAIN_ROTOR = { x: 0, y: 1.75, z: 0 } as const;
export const TAIL_ROTOR = { x: 0.3, y: 1, z: 6.1 } as const;

const DARK: RGB = [0.12, 0.14, 0.19];
const WHITE: RGB = [0.95, 0.96, 0.98];
const GLASS: RGB = [0.16, 0.22, 0.3];
const STEEL: RGB = [0.32, 0.34, 0.38];

/** The police helicopter, plain on purpose (a model takes its place later). It faces -z and hangs round its middle. */
export function createHelicopterBodyMesh(): MeshData {
  const b = createBuilder();
  b.addSubBox(0, 0, 0, 1.9, 1.7, 3.4, DARK, DARK, DARK, DARK, DARK); // cabin
  b.addSubBox(0, -0.1, 0.5, 1.94, 0.7, 1.6, WHITE, WHITE); // doors
  b.addSubBox(0, -0.05, -2.1, 1.5, 1.2, 0.9, GLASS, GLASS, GLASS, GLASS, DARK); // nose
  b.addSubBox(0, 1.1, 0.2, 1, 0.6, 2, DARK, DARK); // engine
  b.addSubBox(0, 1.55, 0, 0.2, 0.4, 0.2, STEEL, STEEL); // mast
  b.addSubBox(0, 0.4, 3.9, 0.5, 0.5, 4.4, DARK, DARK, DARK, DARK, DARK); // tail boom
  b.addSubBox(0, 1.1, 6, 0.16, 1.5, 0.8, WHITE, WHITE); // fin
  for (const x of [-1, 1]) {
    b.addSubBox(x, -1.45, 0, 0.12, 0.12, 3.6, STEEL, STEEL, STEEL, STEEL, STEEL); // skid
    for (const z of [-0.9, 0.9]) b.addSubBox(x * 0.95, -1.1, z, 0.1, 0.7, 0.1, STEEL, STEEL);
  }
  b.addSubBox(0, -1.05, -1.6, 0.5, 0.4, 0.5, STEEL, STEEL, STEEL, STEEL, WHITE); // searchlight
  addLamp(b, LampKind.BeaconRed, -0.5, -0.92, 0.9, 0.4, 0.14, 0.4);
  addLamp(b, LampKind.BeaconBlue, 0.5, -0.92, 0.9, 0.4, 0.14, 0.4);
  return b.build();
}

/** Two crossed blades `spanM` long, flat, round their middle. */
export function createRotorMesh(spanM: number, chordM: number): MeshData {
  const b = createBuilder();
  b.addSubBox(0, 0, 0, spanM, 0.05, chordM, DARK, DARK, DARK, DARK, DARK);
  b.addSubBox(0, 0, 0, chordM, 0.05, spanM, DARK, DARK, DARK, DARK, DARK);
  return b.build();
}
