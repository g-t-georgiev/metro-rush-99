import type { ECSWorld } from '@metro/shared';
import { flatLength, quat, vec3 } from '../../engine/math';
import type { StaticCollider } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';
import { NearbyIndex } from '../../game/nearbyIndex';
import { AVOID_MAX_MS, AVOID_RADIUS_M, isOnStreetLevel, type PedestrianHazard, SLIP_MIN_MS } from '../../game/pedestrianRules';
import { lineOfSightClear } from '../../game/roadRoute';
import { ActiveComponent, KinematicBodyComponent, type PlayerVehicleComponent } from '../components';

/** Walls lower than this can be seen over. */
const EYE_HEIGHT_M = 1.7;

/** A vehicle people mind, with the way its body points (it may slide another way). */
export type Hazard = Required<PedestrianHazard> & { fx: number; fz: number };

/**
 * Every vehicle down in the streets this step. Pooled, so a step allocates
 * nothing once warm.
 */
export class HazardField {
  private readonly pool: Hazard[] = [];
  private count = 0;
  /** Those that move, by place: a walker looks only at the ones near them. */
  private readonly moving = new NearbyIndex<Hazard>();
  /** Those that stand or creep. */
  private readonly slow = new NearbyIndex<Hazard>(AVOID_RADIUS_M);
  /** All of them. */
  public readonly vehicles: Hazard[] = [];
  private readonly colliders: StaticCollider[] = [];
  private readonly walls: StaticCollider[] = [];
  private readonly forward = vec3.create();

  public gather(world: ECSWorld, { vehicle }: PlayerVehicleComponent, dt: number): void {
    this.vehicles.length = 0;
    this.count = 0;
    quat.getForward(this.forward, vehicle.rotation);
    const flat = flatLength(this.forward.x, this.forward.z) || 1;
    const { position, velocity, config } = vehicle;
    this.add(position.x, position.y, position.z, velocity.x, velocity.z, vehicle.angularVelocity.y, config.halfWidth, config.halfLength, this.forward.x / flat, this.forward.z / flat);
    for (const id of world.query(KinematicBodyComponent, ActiveComponent)) {
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      const { body, prevHeadingRad: before } = world.requireComponent(id, KinematicBodyComponent);
      const turned = body.headingRad - before;
      const turnRate = Math.atan2(Math.sin(turned), Math.cos(turned)) / dt;
      const { position: p, velocity: v, headingRad: h } = body;
      this.add(p.x, p.y, p.z, v.x, v.z, turnRate, body.halfWidth ?? body.radius * 0.56, body.halfLength ?? body.radius * 1.15, -Math.sin(h), -Math.cos(h));
    }
  }

  /** Files what `gather` found by place, for the two below. */
  public file(): void {
    this.moving.clear();
    this.slow.clear();
    for (const h of this.vehicles) {
      const speed = flatLength(h.vx, h.vz);
      if (speed >= SLIP_MIN_MS) this.moving.add(h.x, h.z, h);
      if (speed <= AVOID_MAX_MS) this.slow.add(h.x, h.z, h);
    }
  }

  /** The moving vehicles within `NearbyIndex.REACH_M`, further than any reaction to one. */
  public near(x: number, z: number): readonly Hazard[] {
    return this.moving.near(x, z);
  }

  /** The standing and creeping ones that a walker here may have to go round. */
  public inTheWay(x: number, z: number): readonly Hazard[] {
    return this.slow.near(x, z);
  }

  /** Whether someone standing at (px, pz) sees what is at (x, z): people look over rails and cars, not through buildings. */
  public canSee(city: CitySim | undefined, px: number, pz: number, x: number, z: number): boolean {
    if (!city?.spatialGrid) return true;
    this.walls.length = 0;
    for (const c of city.spatialGrid.queryRadius(px, pz, flatLength(x - px, z - pz), this.colliders)) if (c.kind === 'box' && c.max.y > EYE_HEIGHT_M) this.walls.push(c);
    return lineOfSightClear(this.walls, px, pz, x, z);
  }

  private add(x: number, y: number, z: number, vx: number, vz: number, turnRate: number, halfWidth: number, halfLength: number, fx: number, fz: number): void {
    if (!isOnStreetLevel(y)) return;
    const h = (this.pool[this.count] ??= { x: 0, y: 0, z: 0, vx: 0, vz: 0, turnRate: 0, halfWidth: 0, halfLength: 0, fx: 0, fz: 0 });
    this.count++;
    h.x = x;
    h.y = y;
    h.z = z;
    h.vx = vx;
    h.vz = vz;
    h.turnRate = turnRate;
    h.halfWidth = halfWidth;
    h.halfLength = halfLength;
    h.fx = fx;
    h.fz = fz;
    this.vehicles.push(h);
  }
}
