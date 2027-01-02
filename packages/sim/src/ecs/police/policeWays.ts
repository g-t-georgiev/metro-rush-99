import { atHeat, createRng } from '@metro/content';
import type { ECSWorld, EntityId } from '@metro/shared';
import { flatLength } from '../../engine/math';
import type { RaycastVehicle, StaticCollider } from '../../engine/physics';
import { isPost, type Post } from '../../engine/posts';
import type { CitySim } from '../../game/citySim';
import { lineOfSightClear } from '../../game/roadRoute';
import { crossesWater, DEFAULT_RIDE_M, staysOnLevel } from '../aiSystems';
import type { KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '../components';
import { addPostsNear } from '../driving/surroundings';
import { WayChooser, type WayQuestion } from '../driving/wayChooser';
import type { CarAbout } from '../lookAhead';
import { CarsToMind } from './carsToMind';
import type { PoliceState } from './policeState';

/** It looks as far as one this fast at least, m/s: who sets off minds what is ahead too. */
const SETS_OFF_MS = 6;
/** Room for the car itself and for going beside its way, m. */
const BESIDE_M = 12;
/** Less than this beside its way is on it, m. */
const ON_WAY_M = 0.2;

/** Takes a cop's goal and speed, as worked out for its job, and has it go there by the best way (`WayChooser`). It sees to what the cop sees and to what it had in mind, and decides nothing itself. */
export class PoliceWays {
  private readonly chooser = new WayChooser();
  private readonly minds: CarsToMind;
  private readonly random = createRng(29);
  private readonly posts: Post[] = [];
  private readonly nearby: StaticCollider[] = [];
  private readonly walls: StaticCollider[] = [];
  private readonly player: CarAbout = { x: 0, y: 0, z: 0, headingRad: 0, halfWidth: 1, halfLength: 2.2, vx: 0, vz: 0 };

  constructor(private readonly state: PoliceState) {
    this.minds = new CarsToMind(state);
  }

  /** After its goal is set (`steer.seek`). `index` is its place among the cops, so that not all look in the same step. */
  public steer(world: ECSWorld, city: CitySim, id: EntityId, index: number, p: PoliceBrainComponent, kin: Readonly<KinematicBodyComponent>, steer: SteeringComponent, dt: number): void {
    const { ways: rules } = this.state.tuning;
    const { vehicle: car, body } = kin;
    if (!car || !steer.hasTarget || kin.reverseSec > 0 || body.stunTimer > 0) {
      this.forget(p);
      return;
    }
    const { x, z } = car.position;
    const goalM = flatLength(steer.targetX - x, steer.targetZ - z) || 1;
    const [ux, uz] = [(steer.targetX - x) / goalM, (steer.targetZ - z) / goalM];
    // What it has come over already is not still to come.
    if (p.waySideM !== 0) {
      const left = p.waySideM - (car.velocity.z * ux - car.velocity.x * uz) * dt;
      p.waySideM = left * p.waySideM <= 0 || Math.abs(left) < ON_WAY_M ? 0 : left;
    }
    p.wayHoldSec = Math.max(0, p.wayHoldSec - dt);
    p.carsMissedSec -= dt;
    if (p.carsMissedSec <= 0) {
      p.carsMissedSec = rules.missSec;
      p.missesCars = this.random() < atHeat(rules.missShare, this.state.heatLevel);
    }
    if (p.wayInSteps < 0) p.wayInSteps = index % rules.everySteps;
    if (p.wayInSteps-- <= 0) {
      p.wayInSteps = rules.everySteps - 1;
      const way = this.chooser.choose(this.question(world, city, id, p, kin, car, steer), rules);
      if (Math.abs(way.sideM - p.waySideM) > ON_WAY_M) p.wayHoldSec = way.sideM === 0 ? 0 : rules.holdSec;
      [p.waySideM, p.wayAimM, p.wayLimitMs, p.wayClear] = [way.sideM, way.aimM, way.limitMs, way.clear];
    }
    if (p.waySideM !== 0) {
      steer.targetX = x + ux * p.wayAimM - uz * p.waySideM;
      steer.targetZ = z + uz * p.wayAimM + ux * p.waySideM;
    }
    steer.targetSpeed = Math.min(steer.targetSpeed, p.wayLimitMs);
    steer.postsClear = p.wayClear;
    if (p.wayClear) steer.eyesSec = rules.eyesSec;
  }

  private forget(p: PoliceBrainComponent): void {
    p.waySideM = p.wayHoldSec = 0;
    p.wayLimitMs = Infinity;
    p.wayClear = false;
    p.wayInSteps = -1;
  }

  private question(world: ECSWorld, city: CitySim, id: EntityId, p: PoliceBrainComponent, { body }: Readonly<KinematicBodyComponent>, car: RaycastVehicle, steer: Readonly<SteeringComponent>): WayQuestion {
    const { tuning: { ways: rules }, step: { player }, crossers } = this.state;
    const { x, y, z } = car.position;
    const lookMs = Math.max(SETS_OFF_MS, car.forwardSpeedMs);
    const lookM = lookMs * rules.lookSec;
    const near = flatLength(player.position.x - x, player.position.z - z) < rules.nearM;
    this.findPosts(city, car, lookM, rules.postRoomM);
    let walls: readonly StaticCollider[] | null = null;
    return {
      car,
      goalX: steer.targetX,
      goalZ: steer.targetZ,
      speedMs: steer.targetSpeed,
      cornerAccel: steer.cornerAccel,
      cars: p.missesCars ? [] : this.minds.around(world, id, body, lookM, lookMs),
      player: steer.contact === 'ignore' ? null : this.playerCar(player),
      contact: steer.contact,
      posts: this.posts,
      postShare: near ? rules.nearPostShare : 1,
      people: crossers,
      open: (ax, az, bx, bz) => {
        walls ??= this.wallsNear(city, x, z, lookM + BESIDE_M);
        const wheels = Math.max(0, y - DEFAULT_RIDE_M);
        return lineOfSightClear(walls, ax, az, bx, bz, wheels, wheels);
      },
      ground: (toX, toZ) => {
        if (crossesWater(city, x, z, toX, toZ, y) || !staysOnLevel(city, x, y, z, toX, y, toZ)) return null;
        return city.getSurfaceAt && city.getSurfaceAt(toX, toZ, y) !== 'asphalt' ? rules.offRoadCost : 0;
      },
      keptM: p.waySideM,
      hold: p.wayHoldSec > 0,
    };
  }

  private wallsNear(city: CitySim, x: number, z: number, reachM: number): readonly StaticCollider[] {
    this.walls.length = 0;
    for (const c of city.spatialGrid.near(x, z, reachM, this.nearby)) if (!isPost(c)) this.walls.push(c);
    return this.walls;
  }

  /** The posts it could reach; one it is beside already is none it can still steer clear of. */
  private findPosts(city: CitySim, { position: { x, y, z }, config, rotation: q }: Readonly<RaycastVehicle>, lookM: number, roomM: number): void {
    this.posts.length = 0;
    addPostsNear(city, x, y, z, lookM + config.halfLength, this.posts);
    const [fx, fz] = [-2 * (q.x * q.z + q.w * q.y), -(1 - 2 * (q.x * q.x + q.y * q.y))];
    let kept = 0;
    for (const post of this.posts) {
      const [dx, dz] = [post.x - x, post.z - z];
      const room = Math.max(post.halfWidth, post.halfLength) + roomM;
      const beside = Math.abs(dx * fx + dz * fz) < config.halfLength + room && Math.abs(dx * fz - dz * fx) < config.halfWidth + room;
      if (!beside && Math.abs(dx) < lookM + BESIDE_M && Math.abs(dz) < lookM + BESIDE_M) this.posts[kept++] = post;
    }
    this.posts.length = kept;
  }

  private playerCar({ position, velocity, config }: Readonly<RaycastVehicle>): CarAbout {
    const { rotation: q } = this.state.step.player;
    return Object.assign(this.player, { x: position.x, y: position.y, z: position.z, headingRad: Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y)), halfWidth: config.halfWidth, halfLength: config.halfLength, vx: velocity.x, vz: velocity.z });
  }
}
