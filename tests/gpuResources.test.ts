import { describe, expect, test } from 'bun:test';
import { GpuDeleter, GpuResourceTracker } from '../src/engine/gpuResources';

function fakeGl() {
  const deleted: object[] = [];
  const gl: GpuDeleter = {
    deleteBuffer: (b) => void deleted.push(b as object),
    deleteVertexArray: (v) => void deleted.push(v as object),
    deleteTexture: (t) => void deleted.push(t as object),
  };
  return { gl, deleted };
}

describe('GpuResourceTracker (bug: GPU leak on unmount)', () => {
  test('frees every tracked buffer, vertex array and texture', () => {
    const { gl, deleted } = fakeGl();
    const gpu = new GpuResourceTracker(gl);
    const objs = [gpu.buffer({}), gpu.buffer({}), gpu.vao({}), gpu.texture({})];
    expect(gpu.liveCount).toBe(4);
    gpu.disposeAll();
    expect(gpu.liveCount).toBe(0);
    expect(new Set(deleted)).toEqual(new Set(objs));
  });

  test('disposing twice deletes nothing the second time', () => {
    const { gl, deleted } = fakeGl();
    const gpu = new GpuResourceTracker(gl);
    gpu.buffer({});
    gpu.disposeAll();
    gpu.disposeAll();
    expect(deleted.length).toBe(1);
  });
});
