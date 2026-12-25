import type { ECSWorld } from '@metro/shared';
import { vec3 } from '../../engine/math';
import { type AgentPhysicsBody, resolveAgentStaticCollision, type StaticCollider } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';
import { PedestrianBrainComponent } from '../components';

/** The body a pedestrian has against walls. */
export function pedestrianBody(): AgentPhysicsBody {
  return { position: vec3.create(), velocity: vec3.create(), mass: 70, radius: 0.5, stunTimer: 0, headingRad: 0 };
}

export function pointInsideWallOrWater(
  city: CitySim,
  x: number,
  z: number,
  scratch: StaticCollider[],
): boolean {
  return pointInsideWall(city, x, z, scratch) || (city.isWaterAt ? city.isWaterAt(x, z) : city.getSurfaceAt?.(x, z) === 'water');
}

function pointInsideWall(city: CitySim, x: number, z: number, scratch: StaticCollider[]): boolean {
  if (!city.spatialGrid) return false;
  scratch.length = 0;
  const cols = city.spatialGrid.queryRadius(x, z, 1.0, scratch);
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    if (c.kind !== 'box' || c.max.y <= 0.9 || c.min.y > 2.2) continue;
    let px = x;
    let pz = z;
    if (c.turn) {
      const dx = x - c.turn.cx;
      const dz = z - c.turn.cz;
      px = dx * c.turn.cos - dz * c.turn.sin + c.turn.cx;
      pz = dx * c.turn.sin + dz * c.turn.cos + c.turn.cz;
    }
    if (px >= c.min.x - 0.35 && px <= c.max.x + 0.35 && pz >= c.min.z - 0.35 && pz <= c.max.z + 0.35) {
      return true;
    }
  }
  return false;
}

export function keepPedestrianOutOfWalls(
  ped: PedestrianBrainComponent,
  pedBody: AgentPhysicsBody,
  city: CitySim,
  nearbyColliders: StaticCollider[],
): boolean {
  if (!city.spatialGrid) return false;
  pedBody.position.x = ped.position.x;
  pedBody.position.y = 0.8;
  pedBody.position.z = ped.position.z;
  pedBody.velocity.x = ped.diveTimer > 0 ? ped.diveVel.x : 0;
  pedBody.velocity.z = ped.diveTimer > 0 ? ped.diveVel.z : 0;
  nearbyColliders.length = 0;
  const cols = city.spatialGrid.queryRadius(ped.position.x, ped.position.z, 2.5, nearbyColliders);
  let moved = false;
  for (let pass = 0; pass < 2; pass++) {
    if (!resolveAgentStaticCollision(pedBody, cols)) break;
    moved = true;
  }
  if (moved) {
    ped.position.x = pedBody.position.x;
    ped.position.z = pedBody.position.z;
    if (ped.diveTimer > 0) {
      ped.diveVel.x = pedBody.velocity.x;
      ped.diveVel.z = pedBody.velocity.z;
    }
  }
  return moved;
}

/** Pushes any pedestrians spawned inside a building footprint out onto open ground. */
export function keepPedestriansOutOfWalls(ecs: ECSWorld, city: CitySim): void {
  if (!city.spatialGrid) return;
  const scratch: StaticCollider[] = [];
  const pedBody = pedestrianBody();
  const peds = ecs.query(PedestrianBrainComponent);
  for (let i = 0; i < peds.length; i++) {
    const ped = ecs.requireComponent(peds[i], PedestrianBrainComponent);
    if (keepPedestrianOutOfWalls(ped, pedBody, city, scratch)) {
      vec3.copy(ped.prevPosition, ped.position);
    }
  }
}
