import type { Steps } from '@metro/sim/engine/steps';
import type { AgentDresser } from '@metro/sim/game/prefabs';
import { pedestrianMeshKey, populationPedestrianLooks, populationVehicles, type ResolvedPopulation } from '@metro/sim/game/content/population';
import { hexToRgb, type VehicleArchetypeId, type VehicleArchetypeSpec } from '@metro/sim/game/vehicles';
import { createHelicopterBodyMesh, createRotorMesh } from '../engine/helicopterMesh';
import { createPedestrianMesh } from '../engine/mesh';
import type { GPUMesh, WebGL2Renderer } from '../engine/renderer';
import { createAgentDresser, createAgentVehicleMesh, neutralTrafficPaintColor } from './agentVisuals';

/** The meshes of the AI cars and pedestrians, one per model and look. */
export class AgentMeshes {
  private readonly vehicles = new Map<VehicleArchetypeId, GPUMesh>();
  private readonly pedestrians = new Map<string, GPUMesh>();
  private helicopter: GPUMesh[] = [];

  constructor(private readonly renderer: WebGL2Renderer) {}

  /** A car's mesh, made the first time it is asked for. */
  public vehicle(spec: VehicleArchetypeSpec, primaryColor: [number, number, number] = spec.primaryColor): GPUMesh {
    const existing = this.vehicles.get(spec.id);
    if (existing) return existing;
    const mesh = this.renderer.uploadMesh(createAgentVehicleMesh(spec, primaryColor));
    this.vehicles.set(spec.id, mesh);
    return mesh;
  }

  /** Makes everyone a level starts with. */
  public *prepare(population: ResolvedPopulation): Steps<void> {
    const specs = [...populationVehicles(population)];
    const looks = [...populationPedestrianLooks(population)];
    const total = specs.length + looks.length;
    let done = 0;
    this.helicopter = [createHelicopterBodyMesh(), createRotorMesh(10, 0.28), createRotorMesh(1.7, 0.16)].map((mesh) => this.renderer.uploadMesh(mesh));
    for (const spec of specs) {
      this.vehicle(spec, neutralTrafficPaintColor(spec));
      yield { part: 'cars', done: ++done / total };
    }
    for (const look of looks) {
      const mesh = createPedestrianMesh(hexToRgb(look.shirt), { pants: hexToRgb(look.pants), skin: hexToRgb(look.skin), build: look.build });
      this.pedestrians.set(pedestrianMeshKey(look), this.renderer.uploadMesh(mesh));
      yield { part: 'cars', done: ++done / total };
    }
  }

  public dresser(shadowMesh: GPUMesh, whiteTexture: WebGLTexture): AgentDresser {
    return createAgentDresser({
      vehicleMeshes: this.vehicles,
      resolveVehicleMesh: (spec) => this.vehicle(spec),
      shadowMesh,
      pedestrianMeshes: this.pedestrians,
      helicopterMeshes: this.helicopter,
      whiteTexture,
    });
  }

  public dispose(): void {
    for (const mesh of this.helicopter) this.renderer.releaseMesh(mesh);
    this.helicopter = [];
    for (const meshes of [this.vehicles, this.pedestrians]) {
      for (const mesh of meshes.values()) this.renderer.releaseMesh(mesh);
      meshes.clear();
    }
  }
}
