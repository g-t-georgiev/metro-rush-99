import { ECSWorld, EntityId, System, SystemContext } from '@metro/shared';
import { roadblockAt } from '../../game/content/policeTuning';
import { vec3 } from '../../engine/math';
import { StaticCollider } from '../../engine/physics';
import type { PoliceTuning } from '@metro/content';
import type { CitySim } from '../../game/citySim';
import { EscapeExit, knownExit, trustIn } from '../../game/escapeStreets';
import { distancePastRoadblock, leavesRoadblock, pickRoadblockSite, RoadblockSite } from '../../game/policeTactics';
import { barriersBeside, groundBeside } from '../../game/roadBarriers';
import { roadblockSlots } from '../../game/roadblockShape';
import { isSpotVisibleToPlayer } from '../../game/trafficBubble';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, RouteFollowerComponent } from '../components';
import { CityResource } from '../resources';
import { clearCurb } from '../traffic/parkedCarSystem';
import { resumePatrol } from './policePatrolSystem';
import type { PoliceControlRoom } from './policeControlRoom';
import { PoliceState } from './policeState';

/** No parked car is left this near the edge of a roadblock, m. */
const CURB_CLEAR_M = 8;

/** Sets up roadblocks ahead of the player and lifts them again. */
export class PoliceRoadblockSystem extends System {
  public readonly name = 'PoliceRoadblockSystem';
  private readonly sightScratch: StaticCollider[] = [];

  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {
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
    s.roadblockRestSec = Math.max(0, s.roadblockRestSec - dt);

    const block = s.roadblock;
    if (block) {
      block.age += dt;
      let manned = 0;
      const leave = leavesRoadblock(block.site, player.position, player.velocity, s.tuning);
      for (const id of block.cops) {
        const brain = world.getComponent(id, PoliceBrainComponent);
        if (!brain?.roadblock) continue;
        if (leave && brain.seesPlayer && s.anyChasing) {
          this.control.order(world, id, 'chase', 'passed');
        } else manned++;
      }
      if (
        !s.anyChasing ||
        manned === 0 ||
        block.age > s.tuning.roadblock.maxSec ||
        distancePastRoadblock(block.site, player.position.x, player.position.z) > s.tuning.roadblock.clearPastM ||
        // They went another way after all.
        Math.hypot(player.position.x - block.site.x, player.position.z - block.site.z) > (block.expectedFromM ?? Infinity) + s.tuning.roadblock.clearPastM
      ) {
        liftRoadblock(world, s, this.control);
      }
      return;
    }

    // What is left of the last one goes once nobody sees it.
    city.roadBarriers?.clearUnseen(inView);
    if (!s.anyChasing || s.searching || s.heatLevel < s.tuning.roadblock.minHeat || s.roadblockRestSec > 0) return;
    // Try again shortly if there's nowhere to put one right now.
    s.roadblockRestSec = 2;
    const speed = Math.hypot(player.velocity.x, player.velocity.z);
    const rules = roadblockAt(s.tuning, s.heatLevel);
    if (speed < rules.minSpeedMs) return;
    const usual = this.onUsualWay(city.roadGraph, player, rules, inView);
    const site = usual ?? pickRoadblockSite(city.roadGraph, player.position, player.velocity.x, player.velocity.z, rules);
    if (!site || inView(site.x, site.z)) return;
    // Not on top of someone driving there.
    if (s.obstacles.some((o) => !o.parked && Math.hypot(o.x - site.x, o.z - site.z) < (site.halfWidth ?? 10) + 4 && Math.abs((o.y ?? 0) - (site.y ?? 0)) < 3)) return;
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
      if (brain.roadblock || brain.reserve || (brain.chasing && !behind) || !world.requireComponent(id, ActiveComponent).active) continue;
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
    clearCurb(world, site.x, site.z, (site.halfWidth ?? 10) + CURB_CLEAR_M);
    for (let i = 0; i < available.length; i++) {
      const id = available[i];
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      body.position.x = slots[i].x;
      body.position.z = slots[i].z;
      body.position.y = (body.rideHeight ?? 0.65) + heights[i];
      body.headingRad = slots[i].headingRad;
      vec3.set(body.velocity, 0, 0, 0);
      body.stunTimer = 0;
      this.control.order(world, id, 'block', usual ? 'block-known' : 'block', { x: site.x, y: roadY, z: site.z });
      world.requireComponent(id, PoliceBrainComponent).role = 'blocker';
    }
    // Raised roads have rails instead.
    if (city.roadBarriers && Math.abs(roadY) < 0.1) {
      const poses = barriersBeside(site, slots, { lengthM: carLength, widthM: carWidth }, city.roadBarriers.size, rules.closeBesideM, rules.maxGapM, groundBeside(city));
      city.roadBarriers.setOut(poses);
    }
    const expectedFromM = usual ? Math.hypot(player.position.x - site.x, player.position.z - site.z) : undefined;
    s.roadblock = { site, cops: available, slots, expectedFromM, age: 0 };
    s.roadblockRestSec = rules.againSec;
  }

  /** The first place out of sight along the streets by which the player got away before; null if they know none or do not count on it this time. */
  private onUsualWay(
    graph: CitySim['roadGraph'],
    player: { position: Readonly<{ x: number; y: number; z: number }>; velocity: Readonly<{ x: number; z: number }> },
    rules: Readonly<PoliceTuning['roadblock']>,
    inView: (x: number, z: number) => boolean,
  ): RoadblockSite | null {
    const { state: s } = this;
    if (s.tuning.learn.streets === 0 || s.exits.length === 0) return null;
    let exit: EscapeExit | null = null;
    const reach = { ...rules, maxAheadM: Math.max(rules.maxAheadM, s.tuning.learn.maxAheadM) };
    const site = pickRoadblockSite(graph, player.position, player.velocity.x, player.velocity.z, reach, {
      turnAt: (from, at) => {
        const known = knownExit(graph.nodes, s.exits, from.id, at.id);
        exit = known ?? exit;
        return known && graph.nodes[known.to];
      },
      fits: ({ x, z }) => !inView(x, z),
    });
    if (!site || !exit) {
      s.notAt = -1;
      return null;
    }
    // Decided once for each junction, not again every time it looks.
    const { at } = exit as EscapeExit;
    if (at === s.notAt) return null;
    if (s.random() < trustIn(exit, s.tuning.learn)) return site;
    s.notAt = at;
    return null;
  }
}

/** Send the roadblock's cars back to patrolling from the nearest junction. */
export function liftRoadblock(world: ECSWorld, s: PoliceState, control: PoliceControlRoom): void {
  const block = s.roadblock;
  s.roadblock = null;
  if (!block) return;
  const graph = world.requireResource(CityResource).city.roadGraph;
  for (const id of block.cops) {
    const brain = world.getComponent(id, PoliceBrainComponent);
    if (!brain?.roadblock) continue;
    control.liftBlock(world, id);
    const route = world.getComponent(id, RouteFollowerComponent);
    const body = world.getComponent(id, KinematicBodyComponent)?.body;
    if (!route || !body) continue;
    resumePatrol(graph, route, body.position, body.headingRad);
  }
}
