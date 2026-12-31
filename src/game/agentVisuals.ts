import type { PedestrianBuild } from '@metro/content';
import { ECSWorld, EntityId } from '@metro/shared';
import type { PedestrianBrainComponent } from '@metro/sim/ecs/components';
import { EngineSoundComponent, PedestrianBodyComponent, RenderableComponent, ShadowCasterComponent } from '../ecs/presentationComponents';
import type { PedestrianLook } from '@metro/sim/game/content/population';
import { mat4, vec3 } from '@metro/sim/engine/math';
import { createPlainWheelMesh, createVehicleBodyMesh, createWheelMesh, MeshData, mergeMeshes, wheelLayoutOf } from '../engine/mesh';
import { AgentPhysicsBody } from '@metro/sim/engine/physics';
import type { GPUMesh, RenderItem } from '../engine/renderer';
import type { AgentDresser, AgentVehicleLook } from '@metro/sim/game/prefabs';
import { hexToRgb, type VehicleArchetypeId, type VehicleArchetypeSpec } from '@metro/sim/game/vehicles';

/*
 * How AI cars and pedestrians are drawn and heard: their meshes, and the
 * dresser that gives each entity the EntityFactory spawns its render items,
 * blob shadow and engine voice. Client-only.
 */

export function neutralTrafficPaintColor(spec: VehicleArchetypeSpec): [number, number, number] {
  if (spec.roles.includes('traffic') && spec.id !== 'taxi' && spec.bodyStyle !== 'bus') {
    return [0.94, 0.94, 0.94];
  }
  return spec.primaryColor;
}

/**
 * One-draw mesh for an AI car: its body plus four wheels where the player's
 * car carries them at rest (AI cars ride at `restRideHeight`, wheels touching
 * the ground). The wheels don't spin or steer; AI cars are seen from a distance,
 * and from further off with plain wheels (`far`).
 */
export function createAgentVehicleMesh(
  spec: VehicleArchetypeSpec,
  primaryColor: [number, number, number] = spec.primaryColor,
): MeshData {
  const at = wheelLayoutOf(spec);
  const body = createVehicleBodyMesh(spec.bodyStyle, primaryColor, at);
  const withWheels = (wheel: MeshData): MeshData => {
    const wheelAt = (x: number, z: number) => ({ mesh: wheel, offset: { x, y: at.centerY, z }, flipY: x < 0 });
    const mesh = mergeMeshes([
      { mesh: body, offset: { x: 0, y: 0, z: 0 } },
      wheelAt(-at.trackX, at.frontZ),
      wheelAt(at.trackX, at.frontZ),
      wheelAt(-at.trackX, at.rearZ),
      wheelAt(at.trackX, at.rearZ),
    ]);
    // The wheels stay last, in this order: a wreck is drawn without one of them.
    return { ...mesh, wheelIndices: wheel.indices.length };
  };
  return { ...withWheels(createWheelMesh(spec.wheelRadius, spec.wheelWidth)), far: withWheels(createPlainWheelMesh(spec.wheelRadius, spec.wheelWidth)) };
}

export interface AgentLookAssets {
  /** AI car meshes: body with its four wheels baked in (`createAgentVehicleMesh`). */
  vehicleMeshes: ReadonlyMap<VehicleArchetypeId, GPUMesh>;
  /** Optional lazy mesh builder/uploader when streamed roamers spawn outside initial population specs. */
  resolveVehicleMesh?: (spec: VehicleArchetypeSpec) => GPUMesh;
  shadowMesh: GPUMesh;
  /** The police helicopter's body, main rotor and tail rotor. */
  helicopterMeshes: readonly GPUMesh[];
  /** One mesh per build of person; each one's clothes and skin are their item's `colors`. */
  pedestrianMeshes: ReadonlyMap<PedestrianBuild, GPUMesh>;
  whiteTexture: WebGLTexture;
}

/** Draws the spawned AI entities with uploaded meshes. */
export function createAgentDresser(assets: AgentLookAssets): AgentDresser {
  return {
    dressVehicle(ecs: ECSWorld, eid: EntityId, body: AgentPhysicsBody, look: AgentVehicleLook): void {
      const mesh = assets.vehicleMeshes.get(look.spec.id) ?? assets.resolveVehicleMesh?.(look.spec);
      if (!mesh) throw new Error(`No vehicle mesh uploaded for ${look.spec.id}`);
      const item: RenderItem = {
        mesh,
        texture: assets.whiteTexture,
        worldMatrix: mat4.create(),
        tint: [look.tint[0], look.tint[1], look.tint[2], look.tint[3]],
        boundingCenter: vec3.clone(body.position),
        boundingScale: 2.8,
        reflectStrength: look.reflectStrength,
        materialKind: 'car_paint',
      };
      const shadowItem: RenderItem = {
        mesh: assets.shadowMesh,
        texture: assets.whiteTexture,
        worldMatrix: mat4.create(),
        tint: [0.25, 0.25, 0.3, look.shadowAlpha],
        boundingCenter: vec3.create(body.position.x, 0.05, body.position.z),
        boundingScale: 3.0,
        castShadow: false,
        instanced: true,
      };
      ecs
        .addComponent(eid, RenderableComponent, new RenderableComponent([item]))
        .addComponent(eid, ShadowCasterComponent, new ShadowCasterComponent(shadowItem, look.shadow.width, look.shadow.length))
        .addComponent(eid, EngineSoundComponent, new EngineSoundComponent(look.spec.engineSound));
    },
    dressPedestrian(ecs: ECSWorld, eid: EntityId, look: PedestrianLook, brain: PedestrianBrainComponent): void {
      const mesh = assets.pedestrianMeshes.get(look.build);
      if (!mesh) throw new Error(`No pedestrian mesh uploaded for the ${look.build} build`);
      const item: RenderItem = {
        mesh,
        texture: assets.whiteTexture,
        worldMatrix: mat4.create(),
        tint: [1, 1, 1, 1],
        boundingCenter: vec3.create(brain.position.x, 0.8, brain.position.z),
        boundingScale: 1.5,
        instanced: true,
        colors: [hexToRgb(look.shirt), hexToRgb(look.pants), hexToRgb(look.skin)],
      };
      ecs
        .addComponent(eid, RenderableComponent, new RenderableComponent([item]))
        .addComponent(eid, PedestrianBodyComponent, new PedestrianBodyComponent(look.heightScale));
    },
    dressHelicopter(ecs: ECSWorld, eid: EntityId): void {
      const items = assets.helicopterMeshes.map((mesh): RenderItem => ({
        mesh,
        texture: assets.whiteTexture,
        worldMatrix: mat4.create(),
        tint: [1, 1, 1, 1],
        boundingCenter: vec3.create(),
        boundingScale: 9,
      }));
      ecs.addComponent(eid, RenderableComponent, new RenderableComponent(items));
    },
  };
}
