import { ECSWorld, System, SystemContext } from '@metro/shared';
import { vec3 } from '../../engine/math';
import { raycastWorld, StaticCollider } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';
import { flyTowards, noteTrail, trailPoint } from '../../game/helicopterFlight';
import { ActiveComponent, HelicopterComponent } from '../components';
import { CityResource } from '../resources';
import { PoliceState } from './policeState';
import { SightLine } from './sightLine';

/** It looks at the roof of a car, this far above its middle, m. */
const ROOF_M = 0.9;
/** A road this far above a car is over it, not under it, m. */
const COVER_M = 2.5;
/** A player who is suddenly this far away was put somewhere else, m. */
const JUMP_M = 30;
/** It keeps this far above a roof, m, and looks this far ahead for the next one, s. */
const ROOF_CLEAR_M = 8;
const ROOF_AHEAD_SEC = 1.2;
/** No roof is higher than this, m. */
const SKY_M = 600;
const DOWN = { x: 0, y: -1, z: 0 };

/** Sends the helicopter away at once, out of the world. */
export function callOffHelicopter(world: ECSWorld, restSec: number): void {
  for (const id of world.query(HelicopterComponent, ActiveComponent)) {
    const h = world.requireComponent(id, HelicopterComponent);
    if (h.phase === 'away') continue;
    h.phase = 'away';
    h.sees = false;
    h.restSec = restSec;
    world.requireComponent(id, ActiveComponent).active = false;
  }
}

/**
 * The police helicopter of the hottest chases (`helicopter` in the police
 * tuning). It follows the player over the streets they took and tells every
 * cop where they are, until they get under a raised road or out of its view
 * for long enough, or until it has to go home. Runs right after
 * PoliceSightSystem: what it sees counts as seen by the police.
 */
export class PoliceHelicopterSystem extends System {
  public readonly name = 'PoliceHelicopterSystem';
  private readonly sight = new SightLine();
  private readonly above = vec3.create();
  private readonly roofs: StaticCollider[] = [];

  constructor(private readonly state: PoliceState) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { state: s } = this;
    const { city } = world.requireResource(CityResource);
    const n = s.tuning.helicopter;
    for (const id of world.query(HelicopterComponent, ActiveComponent)) {
      const h = world.requireComponent(id, HelicopterComponent);
      const at = s.step.player.position;
      const jumped = Math.hypot(at.x - h.playerX, at.z - h.playerZ) > JUMP_M;
      h.playerX = at.x;
      h.playerZ = at.z;
      if (h.phase === 'away') {
        h.restSec = Math.max(0, h.restSec - ctx.dt);
        if (h.restSec === 0 && this.isWanted()) this.come(h);
      } else if (jumped) {
        callOffHelicopter(world, n.restSec);
      } else {
        this.look(city, h, ctx.dt);
        this.decide(h, ctx.dt);
        this.fly(city, h, ctx.dt);
        if (h.sees) s.step.felt = true;
      }
      world.requireComponent(id, ActiveComponent).active = h.phase !== 'away';
    }
  }

  /** Whether the chase still is one for a helicopter; events with rules of their own have none. */
  private isAllowed(): boolean {
    const { step, anyChasing, arresting } = this.state;
    return anyChasing && !arresting && !step.immune && !step.escape && !step.hunt;
  }

  private isWanted(): boolean {
    const { state: s } = this;
    return s.heatLevel >= s.tuning.helicopter.minHeat && s.step.felt && this.isAllowed();
  }

  /** It turns up far behind the player and high above the roofs. */
  private come(h: HelicopterComponent): void {
    const { step, tuning, calls } = this.state;
    const { fromM, approachM } = tuning.helicopter;
    const { position: p, velocity: v } = step.player;
    const speed = Math.hypot(v.x, v.z);
    // Behind one who stands is any side.
    const dirX = speed > 1 ? v.x / speed : 0;
    const dirZ = speed > 1 ? v.z / speed : -1;
    h.phase = 'coming';
    h.x = p.x - dirX * fromM;
    h.y = approachM;
    h.z = p.z - dirZ * fromM;
    h.vx = h.vz = 0;
    h.headingRad = Math.atan2(-dirX, -dirZ);
    h.sees = false;
    h.unseenSec = h.lookSec = h.overSec = 0;
    h.trail.length = 0;
    calls.push({ kind: 'air', x: h.x, z: h.z });
  }

  /** Whether it sees the player: near enough, no road over them and nothing solid between. */
  private look(city: CitySim, h: HelicopterComponent, dt: number): void {
    const { player } = this.state.step;
    const n = this.state.tuning.helicopter;
    h.unseenSec = h.sees ? 0 : h.unseenSec + dt;
    h.lookSec -= dt;
    if (h.lookSec > 0) return;
    h.lookSec = n.checkSec;
    const { x, y, z } = player.position;
    // Once it has lost them, it only finds them again in the light it moves about.
    const inView = h.phase === 'searching' ? Math.hypot(x - h.aimX, z - h.aimZ) < n.spotM : Math.hypot(x - h.x, y - h.y, z - h.z) < n.sightM;
    h.sees = h.phase !== 'leaving' && inView && city.groundHeightAt(x, z, h.y) < y + COVER_M && this.sight.clear(city, h, player.position, ROOF_M);
  }

  private decide(h: HelicopterComponent, dt: number): void {
    const { state: s } = this;
    const n = s.tuning.helicopter;
    if (h.phase === 'leaving') {
      const { x, z } = s.step.player.position;
      if (Math.hypot(x - h.x, z - h.z) > n.fromM) {
        h.phase = 'away';
        h.restSec = n.restSec;
      }
      return;
    }
    if (h.phase !== 'coming') h.overSec += dt;
    if (!this.isAllowed()) {
      this.leave(h);
    } else if (h.overSec > n.staySec) {
      this.leave(h);
      s.calls.push({ kind: 'air-home', x: h.x, z: h.z });
    } else if (h.sees) {
      h.phase = 'over';
    } else if (h.phase === 'over' && h.unseenSec > n.loseSec) {
      h.phase = 'searching';
      h.searchSec = 0;
      s.calls.push({ kind: 'air-lost', x: s.seenX, z: s.seenZ });
    } else if (h.phase === 'searching' && (h.searchSec += dt) > n.searchSec) {
      this.leave(h);
    }
  }

  private leave(h: HelicopterComponent): void {
    h.phase = 'leaving';
    h.sees = false;
  }

  private fly(city: CitySim, h: HelicopterComponent, dt: number): void {
    const { state: s } = this;
    const n = s.tuning.helicopter;
    const { position: p, velocity: v } = s.step.player;
    h.clockSec += dt;
    noteTrail(h, p);
    if (h.phase === 'leaving') {
      const far = Math.hypot(h.x - p.x, h.z - p.z) || 1;
      this.towards(city, h, h.x + ((h.x - p.x) / far) * n.fromM, n.approachM, h.z + ((h.z - p.z) / far) * n.fromM, 0, 0, dt);
      return;
    }
    if (h.phase === 'searching') {
      // In rings round where the police last knew them to be.
      const turn = (h.searchSec / n.searchSec) * Math.PI * 4;
      h.aimX = s.seenX + Math.cos(turn) * n.circleM;
      h.aimZ = s.seenZ + Math.sin(turn) * n.circleM;
      this.towards(city, h, s.seenX, s.seenY + n.heightM, s.seenZ, 0, 0, dt);
      return;
    }
    h.aimX = p.x;
    h.aimZ = p.z;
    const goal = trailPoint(h, p, n.behindM);
    const missing = Math.hypot(goal.x - h.x, goal.z - h.z);
    this.towards(city, h, goal.x, missing > n.descendM ? n.approachM : goal.y + n.heightM, goal.z, v.x, v.z, dt);
  }

  /** Flies there, but never through a roof on the way. */
  private towards(city: CitySim, h: HelicopterComponent, x: number, y: number, z: number, vx: number, vz: number, dt: number): void {
    const roof = Math.max(this.roofAt(city, h.x, h.z), this.roofAt(city, h.x + h.vx * ROOF_AHEAD_SEC, h.z + h.vz * ROOF_AHEAD_SEC));
    flyTowards(h, x, Math.max(y, roof + ROOF_CLEAR_M), z, vx, vz, this.state.tuning.helicopter, dt);
  }

  private roofAt(city: CitySim, x: number, z: number): number {
    vec3.set(this.above, x, SKY_M, z);
    return raycastWorld(this.above, DOWN, SKY_M, city.spatialGrid.queryRadius(x, z, 1, this.roofs))?.point.y ?? 0;
  }
}
