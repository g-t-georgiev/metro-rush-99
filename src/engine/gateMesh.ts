import { createBuilder, type MeshData, type RGB } from './mesh';

const WHITE: RGB = [1, 1, 1];
const DARK: RGB = [0.05, 0.06, 0.07];
const CHECKS = 16;

/** One post of a race gate, 1 m in every direction and standing on y = 0: scale it. */
export function createGatePostMesh(): MeshData {
  const b = createBuilder();
  b.addSubBox(0, 0.5, 0, 1, 1, 1, WHITE, WHITE);
  return b.build();
}

/** The bar between a gate's posts, 1 m in every direction round its middle; the finish line's is checkered. */
export function createGateBarMesh(checkered: boolean): MeshData {
  const b = createBuilder();
  if (!checkered) b.addSubBox(0, 0, 0, 1, 1, 1, WHITE, WHITE);
  else {
    for (let i = 0; i < CHECKS; i++) {
      for (let row = 0; row < 2; row++) {
        const color = (i + row) % 2 ? DARK : WHITE;
        b.addSubBox((i + 0.5) / CHECKS - 0.5, row * 0.5 - 0.25, 0, 1 / CHECKS, 0.5, 1, color, color);
      }
    }
  }
  return b.build();
}
