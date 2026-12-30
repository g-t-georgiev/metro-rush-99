import { ECSWorld, System, SystemContext } from '@metro/shared';
import { vec3, Vec3 } from '../../engine/math';
import { raycastWorld, StaticCollider } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';
import { flyTowards, noteTrail, trailPoint } from '../../game/helicopterFlight';
import { ActiveComponent, HelicopterComponent } from '../components';
import { CityResource } from '../resources';
import type { PoliceControlRoom } from './policeControlRoom';
import { PoliceState } from './policeState';
import { SightLine } from './sightLine';

/** It looks at the roof of a car, this far above its middle, m. */
const ROOF_M = 0.9;
/** A road this far above a car is over it, not under it, m. */
const COVER_M = 2.5;
/** A player who is suddenly this far away was put somewhere else, m. */
const JUMP_M = 30;
/** It keeps this far above a roof, m, and looks for the next one this far ahead, s, and this near on its way, m. */
const ROOF_CLEAR_M = 8;
const ROOF_AHEAD_SEC = [0.5, 1, 1.6, 2.2];
const ROOF_NEAR_M = [8, 18, 30];
/** Out of a street it turned into, it goes back to a place it can reach on the player's way: how many it tries, and how far apart, m. */
const VIA_TRIES = 10;
const VIA_STEP_M = 10;
/** Half as wide as its rotor, m. */
const WALL_CLEAR_M = 5;
/** Which ways it feels for walls: along its flight and across it. */
const FEELERS = [[1, 0], [0, 1], [0, -1]] as const;
/** Down in a street it climbs over what is lower than this above it, m, such as a raised road; the rest is a building beside it. */
const HOP_M = 12;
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
  private readonly along = vec3.create();
  private readonly roofs: StaticCollider[] = [];

  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {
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
        if (h.restSec === 0 && this.isWanted()) this.come(world, h);
      } else if (jumped) {
        callOffHelicopter(world, n.restSec);
      } else {
        this.look(city, h, ctx.dt);
        this.decide(world, h, ctx.dt);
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
  private come(world: ECSWorld, h: HelicopterComponent): void {
    const { step, tuning } = this.state;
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
    this.control.report(world, 'air', h);
  }

  /** Whether it sees the player: near enough, no road over them and nothing solid between. */
  private look(city: CitySim, h: HelicopterComponent, dt: number): void {
    const { player } = this.state.step;
    const n = this.state.tuning.helicopter;
    h.unseenSec = h.sees ? 0 : h.unseenSec + dt;
    h.lookSec -= dt;
    if (h.lookSec > 0) return;
    h.lookSec = n.checkSec;
    this.choose(city, h);
    const { x, y, z } = player.position;
    // Once it has lost them, it only finds them again in the light it moves about.
    const inView = h.phase === 'searching' ? Math.hypot(x - h.aimX, z - h.aimZ) < n.spotM : Math.hypot(x - h.x, y - h.y, z - h.z) < n.sightM;
    h.sees = h.phase !== 'leaving' && inView && city.groundHeightAt(x, z, h.y) < y + COVER_M && this.sight.clear(city, h, player.position, ROOF_M);
  }

  /**
   * Which way to its place is free, at the height it flies: down in the street
   * it never cuts a corner through a building, and with nothing free it goes
   * over the roofs.
   */
  private choose(city: CitySim, h: HelicopterComponent): void {
    const { position: p, velocity: v } = this.state.step.player;
    const n = this.state.tuning.helicopter;
    const free = (from: Readonly<Vec3>, x: number, z: number) => this.sight.clear(city, from, { x, y: from.y, z }, 0);
    const speed = Math.hypot(v.x, v.z);
    // Only this line is known to be free, so it keeps to it until it looks again.
    const dirX = v.x / Math.max(speed, 1);
    const dirZ = v.z / Math.max(speed, 1);
    const x = p.x + dirX * n.front.aheadM;
    const z = p.z + dirZ * n.front.aheadM;
    if (speed > n.front.minMs && free({ x: p.x, y: p.y + n.front.heightM, z: p.z }, x, z) && free(h, x, z)) {
      h.way = 'front';
      h.viaX = dirX;
      h.viaZ = dirZ;
      return;
    }
    const back = trailPoint(h, p, n.behindM);
    if (free(h, back.x, back.z)) {
      h.way = 'behind';
      return;
    }
    for (let k = 1; k <= VIA_TRIES; k++) {
      const via = trailPoint(h, p, n.behindM + k * VIA_STEP_M);
      if (!free(h, via.x, via.z)) continue;
      h.way = 'via';
      ({ x: h.viaX, y: h.viaY, z: h.viaZ } = via);
      return;
    }
    h.way = 'high';
  }

  private decide(world: ECSWorld, h: HelicopterComponent, dt: number): void {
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
      this.control.report(world, 'air-home', h);
    } else if (h.sees) {
      h.phase = 'over';
    } else if (h.phase === 'over' && h.unseenSec > n.loseSec) {
      h.phase = 'searching';
      h.searchSec = 0;
      this.control.report(world, 'air-lost', { x: s.seenX, y: s.seenY, z: s.seenZ });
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
      h.aimY = s.seenY;
      h.aimZ = s.seenZ + Math.sin(turn) * n.circleM;
      this.towards(city, h, s.seenX, s.seenY + n.heightM, s.seenZ, 0, 0, dt);
      return;
    }
    h.aimX = p.x;
    h.aimY = p.y;
    h.aimZ = p.z;
    if (h.phase === 'over' && h.way === 'front') {
      const x = p.x + h.viaX * n.front.aheadM;
      const z = p.z + h.viaZ * n.front.aheadM;
      const along = v.x * h.viaX + v.z * h.viaZ;
      this.towards(city, h, x, Math.max(p.y, city.groundHeightAt(x, z, h.y)) + n.front.heightM, z, h.viaX * along, h.viaZ * along, dt);
      return;
    }
    if (h.phase === 'over' && h.way === 'via') {
      this.towards(city, h, h.viaX, h.viaY + n.heightM, h.viaZ, 0, 0, dt);
      return;
    }
    const goal = trailPoint(h, p, n.behindM);
    // Its place moves on along the street it is over, whatever way the player goes by now.
    const next = trailPoint(h, p, Math.max(0, n.behindM - 3));
    const k = Math.hypot(v.x, v.z) / (Math.hypot(next.x - goal.x, next.z - goal.z) || 1);
    const far = Math.hypot(goal.x - h.x, goal.z - h.z) > n.descendM && (h.phase === 'coming' || h.way === 'high');
    this.towards(city, h, goal.x, far ? n.approachM : goal.y + n.heightM, goal.z, (next.x - goal.x) * k, (next.z - goal.z) * k, dt);
  }

  /**
   * Flies there, but never through a roof on the way. Where it does not know
   * the way to be free it looks ahead, and stops to climb before a tall one.
   */
  private towards(city: CitySim, h: HelicopterComponent, x: number, y: number, z: number, vx: number, vz: number, dt: number): void {
    const n = this.state.tuning.helicopter;
    const unknown = h.phase !== 'over' || h.way === 'high';
    let ahead = this.roofAt(city, h.x, h.z);
    const over = (px: number, pz: number) => {
      const roof = this.roofAt(city, px, pz);
      if (unknown || roof < h.y + HOP_M) ahead = Math.max(ahead, roof);
    };
    for (const sec of ROOF_AHEAD_SEC) over(h.x + h.vx * sec, h.z + h.vz * sec);
    // And where it would fly if it did not have to stop.
    const far = Math.hypot(x - h.x, z - h.z);
    if (unknown) for (const m of ROOF_NEAR_M) if (far > m) over(h.x + ((x - h.x) / far) * m, h.z + ((z - h.z) / far) * m);
    const up = Math.max(y, ahead + ROOF_CLEAR_M);
    this.keepOffWalls(city, h, dt);
    if (unknown && ahead > h.y - 2) flyTowards(h, h.x, up, h.z, 0, 0, n, dt);
    else flyTowards(h, x, up, z, vx, vz, n, dt);
  }

  /** Swung too wide out of a turn, it slides along the front of a building, not into it. */
  private keepOffWalls(city: CitySim, h: HelicopterComponent, dt: number): void {
    // Ahead, and to either side for one it comes nearer to at a slant.
    for (const [ahead, aside] of FEELERS) {
      const speed = Math.hypot(h.vx, h.vz);
      if (speed < 0.5) return;
      const dirX = h.vx / speed;
      const dirZ = h.vz / speed;
      vec3.set(this.above, h.x, h.y - 1, h.z);
      vec3.set(this.along, dirX * ahead - dirZ * aside, 0, dirZ * ahead + dirX * aside);
      const reach = WALL_CLEAR_M + speed * dt;
      const hit = raycastWorld(this.above, this.along, reach, city.spatialGrid.queryRadius(h.x, h.z, reach + 1, this.roofs));
      if (!hit) continue;
      const into = h.vx * hit.normal.x + h.vz * hit.normal.z;
      // Behind it already: up and out.
      if (into >= 0) continue;
      h.vx -= hit.normal.x * into;
      h.vz -= hit.normal.z * into;
    }
  }

  private roofAt(city: CitySim, x: number, z: number): number {
    vec3.set(this.above, x, SKY_M, z);
    return raycastWorld(this.above, DOWN, SKY_M, city.spatialGrid.queryRadius(x, z, 1, this.roofs))?.point.y ?? 0;
  }
}
