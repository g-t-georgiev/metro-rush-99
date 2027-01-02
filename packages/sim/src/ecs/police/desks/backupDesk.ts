import type { ECSWorld, EntityId } from '@metro/shared';
import type { Vec3 } from '../../../engine/math';
import { flatLength } from '../../../engine/math';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '../../components';
import type { PoliceControlRoom } from '../policeControlRoom';
import type { PoliceState } from '../policeState';

type Seen = (id: EntityId) => boolean;

const away = (world: ECSWorld, id: EntityId, at: Readonly<Vec3>): number => {
  const { position } = world.requireComponent(id, KinematicBodyComponent).body;
  return flatLength(position.x - at.x, position.z - at.z);
};

/**
 * Decides which cars are brought to streets near the player: one that fell
 * behind in a chase, a free one when nobody near can be called, those of a hunt
 * and of an escape that begins on the road. `PoliceRecoverySystem` puts them there, unseen.
 */
export class BackupDesk {
  /** They only catch up with a player one of them sees, and an escape is a matter of outrunning them. */
  private mayCatchUp = false;
  /** How many on the chase are near the player, and how many it has in all. */
  private near = 0;
  private onIt = 0;
  /** How many cars are still to be put near a player who is about to be hunted, and whether that has begun. */
  private toHunt = 0;
  private huntNear = false;

  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {}

  /** Looks the chase over, before `isBehind`, `isSpare` and `needsMore`. */
  public count(world: ECSWorld, cops: readonly EntityId[], at: Readonly<Vec3>, allowed: boolean): void {
    const { state: s } = this;
    this.mayCatchUp = allowed && s.anyChasing && !s.searching && !s.arresting;
    this.onIt = 0;
    this.near = cops.filter((id) => world.requireComponent(id, PoliceBrainComponent).chasing && away(world, id, at) <= s.tuning.catchUp.fromM).length;
  }

  /** Whether a car has been far behind the chase for too long. */
  public isBehind(brain: PoliceBrainComponent, dist: number, dt: number): boolean {
    const { catchUp } = this.state.tuning;
    if (brain.chasing) this.onIt++;
    brain.behindSec = this.mayCatchUp && brain.chasing && !brain.roadblock && brain.cutNode < 0 && dist > catchUp.fromM ? brain.behindSec + dt : 0;
    return brain.behindSec >= catchUp.afterSec;
  }

  /** Whether the others manage without one that is behind; it is out of the chase then. */
  public isSpare(world: ECSWorld, id: EntityId): boolean {
    if (this.near < this.state.wantedCars) return false;
    const brain = world.requireComponent(id, PoliceBrainComponent);
    this.control.endChase(world, id, 'enough');
    brain.heatTimer = 0;
    brain.behindSec = 0;
    this.onIt--;
    return true;
  }

  /** Whether the chase is short of cars and none is near enough to be called (CallDesk). */
  public needsMore(): boolean {
    return this.mayCatchUp && this.state.shortOfCars && this.onIt < this.state.wantedCars;
  }

  /** Just before a hunt begins its cars are put near the player: whether there are any left to bring. */
  public huntIsShort(): boolean {
    const { huntInSec } = this.state.step;
    const { cars, bringSec } = this.state.tuning.hunt;
    const soon = huntInSec <= bringSec;
    if (soon && !this.huntNear) this.toHunt = cars;
    this.huntNear = soon;
    if (!soon || this.state.anyChasing) this.toHunt = 0;
    return this.toHunt > 0;
  }

  /** The next car for the hunt; undefined with enough of them near, or no other to bring. */
  public nextHunter(world: ECSWorld, cops: readonly EntityId[], at: Readonly<Vec3>, seen: Seen): EntityId | undefined {
    const { cars, startM: [, maxM] } = this.state.tuning.hunt;
    const near = (id: EntityId) => away(world, id, at) <= maxM;
    const free = cops.filter((id) => {
      const { wrecked, roadblock, reserve } = world.requireComponent(id, PoliceBrainComponent);
      return !wrecked && !roadblock && !reserve && world.requireComponent(id, ActiveComponent).active;
    });
    const id = free.filter(near).length >= cars ? undefined : free.find((c) => !near(c) && !seen(c));
    if (id === undefined) this.toHunt = 0;
    return id;
  }

  public hunterCame(): void {
    this.toHunt--;
  }

  /**
   * The next cop of an escape that begins on the road, with `toCome` still to
   * come. Until one of them sees the player, those left behind come again.
   */
  public nextForEscape(world: ECSWorld, cops: readonly EntityId[], escape: Readonly<{ copCount: number; toldSec: number }>, toCome: number, at: Readonly<Vec3>, seen: Seen): EntityId | undefined {
    if (toCome > 0) return cops[toCome - 1];
    return escape.toldSec > 0 ? cops.slice(0, escape.copCount).find((c) => this.isTooFar(world, c, at) && !seen(c)) : undefined;
  }

  /** Whether a cop of an escape is too far off to come from where it is. */
  public isTooFar(world: ECSWorld, id: EntityId, at: Readonly<Vec3>): boolean {
    return away(world, id, at) > this.state.tuning.escape.onRoad.maxM;
  }

  /** Sets a cop of an escape on the player. */
  public joinEscape(world: ECSWorld, id: EntityId): void {
    this.control.order(world, id, 'chase', 'escape');
    world.requireComponent(id, PoliceBrainComponent).heatTimer = this.state.tuning.escape.hiddenSec;
  }
}
