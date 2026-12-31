import type { PoliceTuning } from '@metro/content';
import type { ECSWorld, EntityId } from '@metro/shared';
import { flatLength } from '../../../engine/math';
import { distancePastRoadblock, leavesRoadblock, type RoadblockSite } from '../../../game/policeTactics';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '../../components';
import type { PoliceControlRoom } from '../policeControlRoom';
import type { ActiveRoadblock, PoliceState } from '../policeState';

type InView = (x: number, z: number) => boolean;

/** Decides when a roadblock is wanted, which cars stand in it, and when they leave it. `PoliceRoadblockSystem` finds the place and sets it up. */
export class BlockDesk {
  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {}

  public isWanted(): boolean {
    const { state: s } = this;
    return s.anyChasing && !s.searching && !s.frontBlock && s.heatLevel >= s.tuning.roadblock.minHeat && s.roadblockRestSec <= 0;
  }

  /** The cars for a roadblock at `site`: those of the chase who are furthest behind, then the free ones nearest to it. Null with fewer than `wanted`, as half a roadblock stops nobody. */
  public pick(world: ECSWorld, site: Readonly<RoadblockSite>, wanted: number, rules: Readonly<PoliceTuning['roadblock']>, inView: InView): EntityId[] | null {
    const { cops, player } = this.state.step;
    const callable: { id: EntityId; behind: boolean; dist: number }[] = [];
    for (const id of cops) {
      const brain = world.requireComponent(id, PoliceBrainComponent);
      const behind = brain.role === 'blocker';
      if (brain.roadblock || brain.reserve || (brain.chasing && !behind) || !world.requireComponent(id, ActiveComponent).active) continue;
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      if (flatLength(position.x - player.position.x, position.z - player.position.z) < rules.callInM) continue;
      if (inView(position.x, position.z)) continue;
      callable.push({ id, behind, dist: flatLength(position.x - site.x, position.z - site.z) });
    }
    if (callable.length < wanted) return null;
    callable.sort((a, b) => Number(b.behind) - Number(a.behind) || a.dist - b.dist);
    return callable.slice(0, wanted).map((c) => c.id);
  }

  /** Sends those who see the player pass, stop or turn round after them. False once the roadblock is over: nobody left in it, the chase at an end, its time up, or the player long past or gone another way. */
  public hold(world: ECSWorld, block: Readonly<ActiveRoadblock>): boolean {
    const { state: s } = this;
    const { player } = s.step;
    const { maxSec, clearPastM } = s.tuning.roadblock;
    let manned = 0;
    const leave = leavesRoadblock(block.site, player.position, player.velocity, s.tuning);
    for (const id of block.cops) {
      const brain = world.getComponent(id, PoliceBrainComponent);
      if (!brain?.roadblock) continue;
      if (leave && brain.seesPlayer && s.anyChasing) this.control.order(world, id, 'chase', 'passed');
      else manned++;
    }
    return s.anyChasing && manned > 0 && block.age <= maxSec
      && distancePastRoadblock(block.site, player.position.x, player.position.z) <= clearPastM
      && flatLength(player.position.x - block.site.x, player.position.z - block.site.z) <= (block.expectedFromM ?? Infinity) + clearPastM;
  }
}
