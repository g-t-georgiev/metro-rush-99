import { type ECSWorld, type EntityId, System, type SystemContext } from '@metro/shared';
import { vehicleHeading } from '../sim/aiDriver';
import type { RaycastVehicle } from '../engine/physics';
import { DEFAULT_DIFFICULTY } from '@metro/content';
import { SLIPSTREAM } from '../game/content/slipstream';
import type { DifficultyTier } from '../game/missions';
import { pocketBehind, type SlipCar, stepTow } from '../game/slipstream';
import { ActiveComponent, KinematicBodyComponent, PedestrianBrainComponent, PlayerVehicleComponent, SlipstreamComponent } from './components';

/** Used for a body whose own sizes are not known, m. */
const HALF_LENGTH_M = 2.2;
const HALF_WIDTH_M = 0.95;

/** A hair under the speed a pocket needs, squared, so that rounding changes nothing. */
const TOO_SLOW_SQ = (SLIPSTREAM.pocket.fromMs * 0.999) ** 2;

type Lead = SlipCar & { id: EntityId | null };

/** Gives everybody who races the pull of the cars ahead of them, by one rule, for the step to come. */
export class SlipstreamSystem extends System {
  public readonly name = 'SlipstreamSystem';
  public difficulty: DifficultyTier = DEFAULT_DIFFICULTY;
  /** Off where the player's steps are driven again without the other cars: the server's own car, time trials. */
  public playerToo = true;
  /** Cars that are not part of this simulation (other players), to sit behind as well. */
  public others: readonly SlipCar[] = [];
  /** Those fast enough to matter. */
  private readonly leads: Lead[] = [];
  private count = 0;

  public update(world: ECSWorld, ctx: SystemContext): void {
    this.gather(world);
    const shares = SLIPSTREAM.tiers[this.difficulty];
    for (const id of world.query(SlipstreamComponent)) {
      const slip = world.requireComponent(id, SlipstreamComponent);
      const vehicle = world.getComponent(id, PlayerVehicleComponent)?.vehicle ?? world.getComponent(id, KinematicBodyComponent)?.vehicle;
      if (!vehicle) continue;
      const me = this.leads.find((l, i) => i < this.count && l.id === id);
      const share = slip.driver === 'player' && !this.playerToo ? 0 : shares[slip.driver];
      let depth = 0;
      if (me && share > 0) {
        for (let i = 0; i < this.count; i++) {
          if (this.leads[i] !== me) depth = Math.max(depth, pocketBehind(me, this.leads[i], SLIPSTREAM.pocket));
        }
        for (const other of this.others) depth = Math.max(depth, pocketBehind(me, other, SLIPSTREAM.pocket));
      }
      slip.tow = share > 0 ? stepTow(slip.tow, depth, ctx.dt, SLIPSTREAM) : 0;
      vehicle.pull.topSpeed = 1 + SLIPSTREAM.topSpeed * share * slip.tow;
      vehicle.pull.engine = 1 + SLIPSTREAM.engine * share * slip.tow;
    }
  }

  /** Nobody has any of it left: time ran back. */
  public rest(world: ECSWorld): void {
    for (const id of world.query(SlipstreamComponent)) {
      world.requireComponent(id, SlipstreamComponent).tow = 0;
      const vehicle = world.getComponent(id, PlayerVehicleComponent)?.vehicle ?? world.getComponent(id, KinematicBodyComponent)?.vehicle;
      if (vehicle) vehicle.pull.topSpeed = vehicle.pull.engine = 1;
    }
  }

  private gather(world: ECSWorld): void {
    this.count = 0;
    for (const id of world.query(PlayerVehicleComponent)) {
      const { vehicle } = world.requireComponent(id, PlayerVehicleComponent);
      this.put(id, vehicle.position, vehicle.velocity, vehicleHeading(vehicle), vehicle.config);
    }
    for (const id of world.query(KinematicBodyComponent)) {
      if (world.getComponent(id, ActiveComponent)?.active === false || world.hasComponent(id, PedestrianBrainComponent)) continue;
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      this.put(id, body.position, body.velocity, body.headingRad, body);
    }
  }

  private put(
    id: EntityId,
    { x, y, z }: Readonly<RaycastVehicle['position']>,
    v: Readonly<RaycastVehicle['velocity']>,
    headingRad: number,
    { halfLength = HALF_LENGTH_M, halfWidth = HALF_WIDTH_M }: Readonly<{ halfLength?: number; halfWidth?: number }>,
  ): void {
    // Too slow to pull anybody along or to be pulled, whichever way it faces.
    if (v.x * v.x + v.z * v.z < TOO_SLOW_SQ) return;
    const lead = (this.leads[this.count++] ??= { id: null, x: 0, y: 0, z: 0, vx: 0, vz: 0, headingRad: 0, halfLength: 0, halfWidth: 0 });
    lead.id = id;
    lead.x = x;
    lead.y = y;
    lead.z = z;
    lead.vx = v.x;
    lead.vz = v.z;
    lead.headingRad = headingRad;
    lead.halfLength = halfLength;
    lead.halfWidth = halfWidth;
  }
}
