import { ECSWorld, EntityId, System, SystemContext } from '@metro/shared';
import { roadblockAt } from '../../game/content/policeTuning';
import { vec3 } from '../../engine/math';
import { StaticCollider } from '../../engine/physics';
import { distancePastRoadblock, leavesRoadblock, pickRoadblockSite } from '../../game/policeTactics';
import { barriersBeside, groundBeside } from '../../game/roadBarriers';
import { roadblockSlots } from '../../game/roadblockShape';
import { isSpotVisibleToPlayer } from '../../game/trafficBubble';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, RouteFollowerComponent } from '../components';
import { CityResource } from '../resources';
import { resumePatrol } from './policePatrolSystem';
import { PoliceState } from './policeState';

/** Sets up roadblocks ahead of the player and lifts them again. */
export class PoliceRoadblockSystem extends System {
  public readonly name = 'PoliceRoadblockSystem';
  /** Seconds until the next roadblock may be set up. */
  private roadblockCooldown = 4;
  private readonly sightScratch: StaticCollider[] = [];

  constructor(private readonly state: PoliceState) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    this.updateRoadblock(world, this.state.step.cops, this.state.step.player, ctx.dt);
  }

  /**
   * Roadblocks: while a chase is on, out-of-sight patrol cars park across the
   * street the player is fleeing down, short of the next junction, as many as
   * it takes to span it with one way through. They join the chase once the player has passed, turned
   * round or stopped in their sight; else it is lifted when the player is long
   * past, the chase ends, or it times out.
   */
  private updateRoadblock(
    world: ECSWorld,
    cops: readonly number[],
    player: { position: { x: number; y: number; z: number }; velocity: { x: number; z: number }; config: { halfWidth: number } },
    dt: number,
  ): void {
    const { state: s } = this;
    const { city } = world.requireResource(CityResource);
    // Without a camera (a server, a test) nobody is watching.
    const inView = (x: number, z: number): boolean =>
      s.frustum !== null && isSpotVisibleToPlayer(city, s.frustum, player.position.x, player.position.z, x, z, this.sightScratch);
    this.roadblockCooldown = Math.max(0, this.roadblockCooldown - dt);

    const block = s.roadblock;
    if (block) {
      block.age += dt;
      let manned = 0;
      const leave = leavesRoadblock(block.site, player.position, player.velocity, s.tuning);
      for (const id of block.cops) {
        const brain = world.getComponent(id, PoliceBrainComponent);
        if (!brain?.roadblock) continue;
        if (leave && brain.seesPlayer && s.anyChasing) {
          brain.roadblock = false;
          brain.chasing = true;
        } else manned++;
      }
      if (
        !s.anyChasing ||
        manned === 0 ||
        block.age > s.tuning.roadblock.maxSec ||
        distancePastRoadblock(block.site, player.position.x, player.position.z) > s.tuning.roadblock.clearPastM
      ) {
        liftRoadblock(world, s);
      }
      return;
    }

    // What is left of the last one goes once nobody sees it.
    city.roadBarriers?.clearUnseen(inView);
    if (!s.anyChasing || s.searching || s.heatLevel < s.tuning.roadblock.minHeat || this.roadblockCooldown > 0) return;
    // Try again shortly if there's nowhere to put one right now.
    this.roadblockCooldown = 2;
    const speed = Math.hypot(player.velocity.x, player.velocity.z);
    const rules = roadblockAt(s.tuning, s.heatLevel);
    if (speed < rules.minSpeedMs) return;
    const site = pickRoadblockSite(city.roadGraph, player.position, player.velocity.x, player.velocity.z, rules);
    if (!site || inView(site.x, site.z)) return;
    // Not on top of someone driving there.
    if (s.obstacles.some((o) => Math.hypot(o.x - site.x, o.z - site.z) < (site.halfWidth ?? 10) + 4 && Math.abs((o.y ?? 0) - (site.y ?? 0)) < 3)) return;
    const carWidth = 2 * (cops.length > 0 ? (world.requireComponent(cops[0], KinematicBodyComponent).body.halfWidth ?? 0.98) : 0.98);
    const carLength = 2 * (cops.length > 0 ? (world.requireComponent(cops[0], KinematicBodyComponent).body.halfLength ?? 2.2) : 2.2);
    const slots = roadblockSlots(site, { lengthM: carLength, widthM: carWidth }, 2 * player.config.halfWidth, rules, s.random);
    if (!slots) return;
    const wanted = slots.length;

    // Those of the chase who are furthest behind, then the free ones nearest to it.
    const callable: { id: EntityId; behind: boolean; dist: number }[] = [];
    for (const id of cops) {
      const brain = world.requireComponent(id, PoliceBrainComponent);
      const behind = brain.role === 'blocker';
      if (brain.roadblock || (brain.chasing && !behind) || !world.requireComponent(id, ActiveComponent).active) continue;
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      if (Math.hypot(position.x - player.position.x, position.z - player.position.z) < rules.callInM) continue;
      if (inView(position.x, position.z)) continue;
      callable.push({ id, behind, dist: Math.hypot(position.x - site.x, position.z - site.z) });
    }
    callable.sort((a, b) => Number(b.behind) - Number(a.behind) || a.dist - b.dist);
    const available = callable.slice(0, wanted).map((c) => c.id);
    // Half a roadblock stops nobody.
    if (available.length < wanted) return;

    // Each stands on this road, not on another that passes over or under it.
    const roadY = site.y ?? 0;
    const heights = slots.map((s) => (city.groundHeightAt ? city.groundHeightAt(s.x, s.z, roadY + 0.5) : roadY));
    if (heights.some((h) => Math.abs(h - roadY) > 1)) return;
    for (let i = 0; i < available.length; i++) {
      const id = available[i];
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      body.position.x = slots[i].x;
      body.position.z = slots[i].z;
      body.position.y = (body.rideHeight ?? 0.65) + heights[i];
      body.headingRad = slots[i].headingRad;
      vec3.set(body.velocity, 0, 0, 0);
      body.stunTimer = 0;
      const brain = world.requireComponent(id, PoliceBrainComponent);
      brain.roadblock = true;
      brain.role = 'blocker';
    }
    // Raised roads have rails instead.
    if (city.roadBarriers && Math.abs(roadY) < 0.1) {
      const poses = barriersBeside(site, slots, { lengthM: carLength, widthM: carWidth }, city.roadBarriers.size, rules.closeBesideM, rules.maxGapM, groundBeside(city));
      city.roadBarriers.setOut(poses);
    }
    s.calls.push({ kind: 'block', x: site.x, z: site.z });
    s.roadblock = { site, cops: available, slots, age: 0 };
    this.roadblockCooldown = rules.againSec;
  }
}

/** Send the roadblock's cars back to patrolling from the nearest junction. */
export function liftRoadblock(world: ECSWorld, s: PoliceState): void {
  const block = s.roadblock;
  s.roadblock = null;
  if (!block) return;
  const graph = world.requireResource(CityResource).city.roadGraph;
  for (const id of block.cops) {
    const brain = world.getComponent(id, PoliceBrainComponent);
    if (!brain?.roadblock) continue;
    brain.roadblock = false;
    const route = world.getComponent(id, RouteFollowerComponent);
    const body = world.getComponent(id, KinematicBodyComponent)?.body;
    if (!route || !body) continue;
    resumePatrol(graph, route, body.position, body.headingRad);
  }
}
