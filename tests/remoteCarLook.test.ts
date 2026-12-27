import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { RemoteVehicleComponent } from '../src/ecs/presentationComponents';
import { dressRemoteCar, spawnRemoteCar } from '../src/ecs/systems';
import type { GPUMesh } from '../src/engine/renderer';
import { wheelLayoutOf } from '../src/engine/vehicleMesh';
import { findVehicleSpec } from '@metro/sim/game/vehicles';

const mesh = (name: string) => ({ name }) as unknown as GPUMesh;

describe('remote cars in their own car', () => {
  test('a known car swaps body, wheels and wheel positions; the tint stays the player colour', () => {
    const world = new ECSWorld();
    const id = spawnRemoteCar(world, { body: mesh('coupe'), wheel: mesh('wheel'), texture: {} as WebGLTexture }, {
      peerId: 'p1',
      name: 'Bus Driver',
      color: [0.2, 0.6, 1],
      tint: [0.2, 0.6, 1, 1],
    });
    const remote = world.requireComponent(id, RemoteVehicleComponent);
    const bus = findVehicleSpec('metro_bus')!;
    const wheels = wheelLayoutOf(bus);
    dressRemoteCar(remote, { body: mesh('bus'), wheel: mesh('bus-wheel'), wheels });
    expect((remote.renderItems[0].mesh as unknown as { name: string }).name).toBe('bus');
    expect(remote.renderItems.slice(1).map((r) => (r.mesh as unknown as { name: string }).name)).toEqual(Array(4).fill('bus-wheel'));
    expect(remote.renderItems[0].tint).toEqual([0.2, 0.6, 1, 1]);
    const [fl, , , rr] = remote.wheelNodes.map((n) => [n.position.x, n.position.y, n.position.z]);
    expect(fl).toEqual([-wheels.trackX, wheels.centerY, wheels.frontZ]);
    expect(rr).toEqual([wheels.trackX, wheels.centerY, wheels.rearZ]);
  });
});
