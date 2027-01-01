import type { ECSWorld, EntityId } from '@metro/shared';
import { flatLength, vec3 } from '../../engine/math';
import { PEOPLE_TUNING } from '../../game/content/peopleTuning';
import { computePedestrianAvoidance } from '../../game/pedestrianRules';
import { PedestrianBrainComponent, PedestrianCompanionComponent } from '../components';
import { fearPace } from './fear';
import type { Hazard } from './hazards';

const { groups: GROUPS } = PEOPLE_TUNING;
/** Nearer than this to their place they look where the group goes, not where they step. */
const IN_PLACE_M = 0.7;
const TURN_PER_SEC = 6;

type Blocked = ((x: number, z: number) => boolean) | undefined;

/**
 * Keeps friends together: the first of a group walks the way every walker does
 * (`PedestrianWalk`), the others beside or behind. On a crossing they count as
 * crossing too, so drivers mind all of them.
 */
export class PedestrianCompanions {
  private readonly place = { x: 0, z: 0 };

  /** Tells each group's first one how far behind the others are. */
  public update(world: ECSWorld): void {
    for (const id of world.query(PedestrianCompanionComponent, PedestrianBrainComponent)) {
      const lead = this.leadOf(world, id);
      const ped = world.requireComponent(id, PedestrianBrainComponent);
      if (flatLength(ped.position.x - lead.position.x, ped.position.z - lead.position.z) > GROUPS.waitM) lead.waits = true;
    }
  }

  /** Puts everyone who walks with `leader` (or with anybody) down by their side. */
  public gather(world: ECSWorld, isBlocked: Blocked, onRoad?: (x: number, z: number) => boolean, leader?: EntityId): void {
    for (const id of world.query(PedestrianCompanionComponent, PedestrianBrainComponent)) {
      const with_ = world.requireComponent(id, PedestrianCompanionComponent);
      if (leader !== undefined && with_.leader !== leader) continue;
      const ped = world.requireComponent(id, PedestrianBrainComponent);
      const lead = this.leadOf(world, id);
      const { x, z } = this.spotFor(with_, lead, isBlocked, onRoad);
      vec3.set(ped.position, x, 0, z);
      vec3.copy(ped.prevPosition, ped.position);
      ped.headingRad = ped.prevHeadingRad = lead.headingRad;
    }
  }

  public walk(world: ECSWorld, id: EntityId, ped: PedestrianBrainComponent, hazards: readonly Hazard[], dt: number, isBlocked: Blocked, onRoad?: (x: number, z: number) => boolean): void {
    const lead = this.leadOf(world, id);
    if (lead.crossing) {
      ped.crossing = lead.crossing;
      ped.walkT = lead.walkT;
    } else if (ped.crossing) {
      // The first one is over, this one may not be yet.
      if (onRoad?.(ped.position.x, ped.position.z)) ped.walkT = 0.5;
      else ped.crossing = null;
    }
    const spot = this.spotFor(world.requireComponent(id, PedestrianCompanionComponent), lead, isBlocked, onRoad);
    const avoid = computePedestrianAvoidance(ped.position.x, ped.position.z, hazards, hazards.length);
    const dx = spot.x + avoid.sx * 0.85 - ped.position.x;
    const dz = spot.z + avoid.sz * 0.85 - ped.position.z;
    const far = flatLength(dx, dz);
    const top = lead.walkSpeed * Math.max(fearPace(ped), fearPace(lead)) * (1 + GROUPS.hurryBy * Math.min(1, far));
    const move = Math.min(far * Math.min(1, 4 * dt), top * dt);
    if (far > 0.001) {
      ped.position.x += (dx / far) * move;
      ped.position.z += (dz / far) * move;
    }
    if (ped.hopTimer > 0) return;
    const want = far > IN_PLACE_M ? Math.atan2(-dx, -dz) : lead.headingRad;
    const turn = want - ped.headingRad;
    ped.headingRad += Math.atan2(Math.sin(turn), Math.cos(turn)) * Math.min(1, TURN_PER_SEC * dt);
  }

  private leadOf(world: ECSWorld, id: EntityId): PedestrianBrainComponent {
    return world.requireComponent(world.requireComponent(id, PedestrianCompanionComponent).leader, PedestrianBrainComponent);
  }

  /** Beside the first one; on their other side, behind them or right with them where a wall or the road is in the way. */
  private spotFor(with_: PedestrianCompanionComponent, lead: PedestrianBrainComponent, isBlocked: Blocked, onRoad?: (x: number, z: number) => boolean): { x: number; z: number } {
    const fx = -Math.sin(lead.headingRad);
    const fz = -Math.cos(lead.headingRad);
    const { place } = this;
    for (let k = 0; k < 4; k++) {
      const sideM = k === 0 ? with_.sideM : k === 1 ? -with_.sideM : 0;
      const backM = k < 2 ? with_.backM : k === 2 ? GROUPS.behindM * with_.order : 0;
      place.x = lead.position.x - fz * sideM - fx * backM;
      place.z = lead.position.z + fx * sideM - fz * backM;
      if (k < 3 && !isBlocked?.(place.x, place.z) && (lead.crossing !== null || !onRoad?.(place.x, place.z))) break;
    }
    return place;
  }
}
