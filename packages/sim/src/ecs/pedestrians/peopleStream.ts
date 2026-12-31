import type { DifficultyTier, TimeOfDay } from '@metro/content';
import type { ECSWorld, EntityId } from '@metro/shared';
import { cellKey } from '../../engine/cellKey';
import { flatLength, lerp } from '../../engine/math';
import type { StaticCollider } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';
import { PEOPLE_TUNING } from '../../game/content/peopleTuning';
import type { SidewalkNetwork, SidewalkSegment } from '../../game/pedestrianRules';
import { peopleOut } from '../../game/streetFullness';
import { isSpotVisibleToPlayer, type VelocityCameraFrustum } from '../../game/trafficBubble';
import { ActiveComponent, PedestrianBrainComponent, PedestrianCompanionComponent, type PlayerVehicleComponent } from '../components';
import { isAbout } from '../walkersNear';
import { placeOnStrip } from './sidewalks';

const { around: AROUND } = PEOPLE_TUNING;
/** The squares sidewalks are looked up by. */
const CELL_M = 48;
/** A turn that never repeats, so that tries in a row look all round (the golden ratio), and another for how far off. */
const TURN_SHARE = 0.61803398875;
const REACH_SHARE = 0.75487766625;
/** Neighbours in the list start looking in different places. */
const APART = 0.137;
/** Nobody is put down on the very end of a strip. */
const FROM_END = 0.15;

/** The sidewalks by map square, crosswalks left out. */
const strips = new WeakMap<SidewalkNetwork, Map<number, SidewalkSegment[]>>();

function stripsOf(net: SidewalkNetwork): Map<number, SidewalkSegment[]> {
  let cells = strips.get(net);
  if (cells) return cells;
  strips.set(net, (cells = new Map()));
  for (const seg of net.segments) {
    if (seg.crossing) continue;
    const pieces = Math.max(1, Math.ceil(flatLength(seg.bx - seg.ax, seg.bz - seg.az) / (CELL_M / 2)));
    for (let i = 0; i <= pieces; i++) {
      const key = cellKey(Math.floor(lerp(seg.ax, seg.bx, i / pieces) / CELL_M), Math.floor(lerp(seg.az, seg.bz, i / pieces) / CELL_M));
      const cell = cells.get(key);
      if (!cell) cells.set(key, [seg]);
      else if (cell[cell.length - 1] !== seg) cell.push(seg);
    }
  }
  return cells;
}

/**
 * Keeps the streets round the player peopled: who is far behind is put down on
 * a sidewalk nearer to them. Neither the place they leave nor the new one may
 * be in the player's view, mirror included. Crowds and whoever is on a
 * crossing stay where they are.
 */
export class PeopleStream {
  public frustum: VelocityCameraFrustum | null = null;
  public timeOfDay: TimeOfDay = 'noon';
  public difficulty: DifficultyTier = 'normal';
  public shareOut = peopleOut;
  private readonly colliders: StaticCollider[] = [];
  private readonly friends = new Map<EntityId, EntityId[]>();
  /** Counts the tries, so that each looks somewhere else. */
  private tries = 0;
  private movedInStep = 0;

  public begin(world: ECSWorld): void {
    this.movedInStep = 0;
    if (this.friends.size > 0) return;
    for (const id of world.query(PedestrianCompanionComponent)) {
      const { leader } = world.requireComponent(id, PedestrianCompanionComponent);
      const group = this.friends.get(leader);
      if (group) group.push(id);
      else this.friends.set(leader, [id]);
    }
  }

  /** Moves the walker `id`, the `i`th of the city's people, nearer to the player if it is time; true if they were. */
  public update(world: ECSWorld, id: EntityId, i: number, player: PlayerVehicleComponent, city: CitySim, net: SidewalkNetwork): boolean {
    if (this.movedInStep >= AROUND.perStep || city.halfExtent < AROUND.cityHalfM) return false;
    const ped = world.requireComponent(id, PedestrianBrainComponent);
    if (ped.crossing !== null || ped.pauseMaxSec > 0 || ped.diveTimer > 0 || ped.hopTimer > 0) return false;
    const { position, velocity } = player.vehicle;
    const isOut = isAbout(world, id);
    if (isOut && flatLength(ped.position.x - position.x, ped.position.z - position.z) <= AROUND.beyondM) return false;
    const group = this.friends.get(id) ?? NOBODY;
    // A higher share brings more of them, and keeps those of a lower one.
    const comesOut = ((i * TURN_SHARE) % 1) < this.shareOut(this.timeOfDay, this.difficulty);
    if (!isOut && !comesOut) return false;
    if (isOut && [id, ...group].some((each) => this.isSeen(city, position, world.requireComponent(each, PedestrianBrainComponent).position))) return false;
    if (!comesOut) {
      for (const each of [id, ...group]) world.requireComponent(each, ActiveComponent).active = false;
      return false;
    }
    if (!this.placeNear(ped, i, position, velocity, city, net)) return false;
    for (const each of [id, ...group]) world.requireComponent(each, ActiveComponent).active = true;
    this.movedInStep++;
    return true;
  }

  private placeNear(ped: PedestrianBrainComponent, i: number, at: { x: number; z: number }, velocity: { x: number; z: number }, city: CitySim, net: SidewalkNetwork): boolean {
    const cells = stripsOf(net);
    const [from, to] = AROUND.ringM;
    // On the way the player is going there are more of them: that is where they will be seen.
    const speed = flatLength(velocity.x, velocity.z);
    const lead = Math.min(1, speed / AROUND.fullSpeedMs) * AROUND.aheadM;
    const [cx, cz] = speed > 0.1 ? [at.x + (velocity.x / speed) * lead, at.z + (velocity.z / speed) * lead] : [at.x, at.z];
    for (let k = 0; k < AROUND.tries; k++) {
      const n = this.tries++;
      const angle = ((n * TURN_SHARE + i * APART) % 1) * Math.PI * 2;
      const reach = to * Math.sqrt((n * REACH_SHARE + i * APART) % 1);
      const strip = cells.get(cellKey(Math.floor((cx + Math.cos(angle) * reach) / CELL_M), Math.floor((cz + Math.sin(angle) * reach) / CELL_M)));
      if (!strip) continue;
      const seg = strip[n % strip.length];
      const walkT = FROM_END + ((n * REACH_SHARE) % 1) * (1 - 2 * FROM_END);
      const spot = { x: lerp(seg.ax, seg.bx, walkT), z: lerp(seg.az, seg.bz, walkT) };
      const away = flatLength(spot.x - at.x, spot.z - at.z);
      if (away < from || away > AROUND.beyondM - AROUND.marginM || this.isSeen(city, at, spot)) continue;
      placeOnStrip(ped, seg, walkT, n % 2 === 0 ? 1 : -1);
      return true;
    }
    return false;
  }

  private isSeen(city: CitySim, player: { x: number; z: number }, { x, z }: { x: number; z: number }): boolean {
    return isSpotVisibleToPlayer(city, this.frustum, player.x, player.z, x, z, this.colliders);
  }
}

const NOBODY: readonly EntityId[] = [];
