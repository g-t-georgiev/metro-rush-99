import { atHeat, createRng } from '@metro/content';
import type { ECSWorld, EntityId } from '@metro/shared';
import { flatLength } from '../../engine/math';
import type { AgentPhysicsBody } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';
import type { TrafficObstacle } from '../../game/trafficRules';
import { minTurnRadiusFor } from '../agentSystems';
import { KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '../components';
import { aimAtPoint, type CarAbout, type Drive, freeFor } from '../lookAhead';
import type { PoliceDriving } from './policeDriving';
import type { PoliceState } from './policeState';

/** Slower than this a cop has time to see for itself, m/s. */
const HARMLESS_MS = 4;
/** One slower than this stands, and gives way to nobody, m/s. */
const STANDS_MS = 1;
/** Cars further apart in height than this are on different roads, m. */
const LEVEL_M = 2.5;
/** It aims at least this far ahead, m and s, or going to the side would be a jerk. */
const AIM_M = 12;
const AIM_SEC = 0.8;
/** How far apart the points are at which a way is held against the cars, m. */
const STEP_M = 1.5;

/**
 * Has chasing cops mind where the others will be, and not only where they are: each drives its way in its head, and
 * with a cop, a wreck or traffic on it takes the cheapest place beside it, or brakes. Of two cops the one nearer to the
 * player keeps its way. The player's car is never among them: what a cop does to that is decided elsewhere.
 */
export class CarWatch {
  private readonly random = createRng(23);
  private readonly cars: CarAbout[] = [];
  private readonly givesWay = new Set<TrafficObstacle>();
  private step = 0;

  constructor(private readonly state: PoliceState, private readonly driving: PoliceDriving) {}

  public beginStep(): void {
    this.step++;
  }

  public keepClear(world: ECSWorld, city: CitySim, id: EntityId, index: number, p: PoliceBrainComponent, { body, vehicle, reverseSec }: Readonly<KinematicBodyComponent>, steer: SteeringComponent, dt: number): void {
    const { cars: rules } = this.state.tuning;
    const speedMs = flatLength(body.velocity.x, body.velocity.z);
    if (rules.lookSec === 0 || !steer.hasTarget || reverseSec > 0 || body.stunTimer > 0 || speedMs < HARMLESS_MS) {
      p.carSideM = 0;
      p.carLimitMs = Infinity;
      return;
    }
    p.carsMissedSec -= dt;
    if (p.carsMissedSec <= 0) {
      p.carsMissedSec = rules.missSec;
      p.missesCars = this.random() < atHeat(rules.missShare, this.state.heatLevel);
    }
    const { x, z } = body.position;
    const far = flatLength(steer.targetX - x, steer.targetZ - z) || 1;
    const [ux, uz] = [(steer.targetX - x) / far, (steer.targetZ - z) / far];
    const placeAt = (sideM: number, aimM: number) => (sideM === 0 ? { x: steer.targetX, z: steer.targetZ } : { x: x + ux * aimM - uz * sideM, z: z + uz * aimM + ux * sideM });
    if ((this.step + index) % rules.everySteps === 0) {
      const grip = this.driving.grip(vehicle);
      const drive: Drive = { speedMs, lookM: speedMs * rules.lookSec, circleM: Math.max(minTurnRadiusFor(body), (speedMs * speedMs) / grip), lateM: speedMs * rules.steerSec, roomM: rules.roomM, stepM: STEP_M };
      p.carSideM = p.missesCars ? 0 : this.pick(world, city, id, p, body, drive, placeAt);
      if (p.missesCars) p.carLimitMs = Infinity;
    }
    if (p.carSideM !== 0) ({ x: steer.targetX, z: steer.targetZ } = placeAt(p.carSideM, p.carAimM));
    steer.targetSpeed = Math.min(steer.targetSpeed, p.carLimitMs);
  }

  /** How far to the side a cop goes, m; notes how far on it has to be there, and how fast it may go. */
  private pick(world: ECSWorld, city: CitySim, id: EntityId, p: PoliceBrainComponent, body: Readonly<AgentPhysicsBody>, drive: Readonly<Drive>, placeAt: (sideM: number, aimM: number) => { x: number; z: number }): number {
    const { cars: rules } = this.state.tuning;
    p.carLimitMs = Infinity;
    const cars = this.carsFor(world, id, body, drive);
    if (cars.length === 0) return 0;
    const { x, y, z } = body.position;
    const self = { x, y, z, headingRad: body.headingRad, halfWidth: body.halfWidth ?? 1, halfLength: body.halfLength ?? 2.2 };
    const freeTo = (sideM: number): number => freeFor(self, aimAtPoint(body, placeAt(sideM, p.carAimM)), drive, cars);
    const straightM = freeTo(0);
    if (straightM === Infinity) return 0;
    // Beside it by the time it gets there.
    p.carAimM = Math.max(AIM_M, drive.speedMs * AIM_SEC, straightM);
    const costOf = (sideM: number): number => Math.abs(sideM) + Math.abs(sideM - p.carSideM) * rules.changeCost;
    const sides = rules.sidesM.flatMap((m) => [m, -m]).sort((a, b) => costOf(a) - costOf(b));
    let [best, bestM] = [0, straightM];
    for (const sideM of sides) {
      const freeM = freeTo(sideM);
      if (freeM <= bestM) continue;
      const to = placeAt(sideM, p.carAimM);
      if (!this.driving.corridorClear(city, x, y, z, to.x, y, to.z)) continue;
      [best, bestM] = [sideM, freeM];
      if (freeM === Infinity) return best;
    }
    // No way is free: the longest one, and slow enough to do little harm at its end.
    p.carLimitMs = Math.sqrt(HARMLESS_MS ** 2 + 2 * rules.brakeMs2 * bestM);
    return best;
  }

  /** The cars a cop has to mind, and how they move: all but the cops behind it, who give way. */
  private carsFor(world: ECSWorld, id: EntityId, body: Readonly<AgentPhysicsBody>, drive: Readonly<Drive>): readonly CarAbout[] {
    const { obstacles, obstacleOf, step: { cops, player } } = this.state;
    const { x, y, z } = body.position;
    const ownM = flatLength(player.position.x - x, player.position.z - z);
    this.givesWay.clear();
    for (const cop of cops) {
      const o = obstacleOf.get(cop);
      if (!o || cop === id) continue;
      const p = world.requireComponent(cop, PoliceBrainComponent);
      if (p.chasing && !p.wrecked && (o.speedMs ?? 0) > STANDS_MS && flatLength(player.position.x - o.x, player.position.z - o.z) > ownM) this.givesWay.add(o);
    }
    const own = obstacleOf.get(id);
    const [fx, fz] = [-Math.sin(body.headingRad), -Math.cos(body.headingRad)];
    this.cars.length = 0;
    for (const o of obstacles) {
      if (o === own || Math.abs((o.y ?? y) - y) > LEVEL_M) continue;
      const [dx, dz] = [o.x - x, o.z - z];
      const ms = o.speedMs ?? 0;
      const reach = drive.lookM + ms * (drive.lookM / drive.speedMs) + 6;
      // Whoever is behind minds us, not we them.
      if (Math.abs(dx) > reach || Math.abs(dz) > reach || dx * fx + dz * fz < 0 || this.givesWay.has(o)) continue;
      this.cars.push({ x: o.x, y: o.y ?? y, z: o.z, headingRad: o.headingRad, halfWidth: o.halfWidth ?? 1, halfLength: o.halfLength ?? 2.2, vx: -Math.sin(o.headingRad) * ms, vz: -Math.cos(o.headingRad) * ms });
    }
    return this.cars;
  }
}
