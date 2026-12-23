/**
 * One number for a grid cell, up to 32,768 cells either way. It fits a 32-bit
 * integer: a `Map` finds those much faster than larger numbers.
 */
export function cellKey(ix: number, iz: number): number {
  return ((ix & 0xffff) << 16) | (iz & 0xffff);
}
