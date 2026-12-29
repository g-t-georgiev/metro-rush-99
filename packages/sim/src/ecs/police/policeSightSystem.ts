import { ECSWorld, System, SystemContext } from '@metro/shared';
import { clamp, vec3, Vec3 } from '../../engine/math';
import { AgentPhysicsBody, RaycastVehicle, raycastWorld, StaticCollider } from '../../engine/physics';
import { CitySim } from '../../game/citySim';
import { speedLimitAt } from '../../game/speedLimits';
import { DEFAULT_RIDE_M, impactSpeed } from '../aiSystems';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '../components';
import { AgentImpactEvent } from '../events';
import { CityResource } from '../resources';
import { joinChase, PoliceState } from './policeState';
import { endNudge } from './policeTeamSystem';

/** From here a driver looks out, above the middle of the car. */
const COP_EYE_M = 0.8;
/** Anything thinner than this both ways, m, is a post: it hides nobody. */
const POST_M = 1.2;
/** Slower than this the player stands still, m/s. */
const STANDS_MS = 1;

/** What each cop sees and feels: whether the player is in its sight, whether they rammed it, and whether what they do is worth a chase. */
export class PoliceSightSystem extends System {
  public readonly name = 'PoliceSightSystem';
  private readonly eye = vec3.create();
  private readonly gaze = vec3.create();
  private readonly sightScratch: StaticCollider[] = [];
  private readonly solid: StaticCollider[] = [];

  constructor(private readonly state: PoliceState) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { state: s } = this;
    const { cops, player, speedMs: playerSpeed, escape, escapeCops, waiting: escapeWaiting, immune: policeImmune, loseAfterSec: loseAfter } = s.step;
    const { city } = world.requireResource(CityResource);
    // Being rammed (last step) puts a cop on the player's tail.
    const impacts = world.events.read(AgentImpactEvent);
    // The special ones come last; PoliceReserveSystem says which of them are out.
    let usual = 0;
    for (const id of cops) if (!world.requireComponent(id, PoliceBrainComponent).reserve) usual++;
    const activeQuota = Math.max(escapeCops, s.step.hunt ? s.tuning.hunt.cars : 0, Math.round(usual * clamp(s.density, 0, 1)));
    const offends = this.offends(city, player, playerSpeed, impacts);
    const chaseOn = cops.some((id) => world.requireComponent(id, PoliceBrainComponent).chasing);
    let felt = false;
    s.otherCopCoords.length = 0;
    for (let i = 0; i < cops.length; i++) {
      const id = cops[i];
      const p = world.requireComponent(id, PoliceBrainComponent);
      const state = world.requireComponent(id, ActiveComponent);
      if (!p.reserve) state.active = i < activeQuota;
      if (!state.active || p.wrecked) {
        p.chasing = false;
        p.roadblock = false;
        p.role = 'patrol';
        p.searchTimer = 0;
        continue;
      }
      const kin = world.requireComponent(id, KinematicBodyComponent);
      const { body } = kin;
      s.otherCopCoords.push({ x: body.position.x, z: body.position.z });
      const distToPlayer = Math.hypot(player.position.x - body.position.x, player.position.z - body.position.z);
      const impactMs = impactSpeed(impacts, id);
      // A cop on its round that runs into somebody who stands still has itself to blame, unless they are after them.
      const ownFault = !chaseOn && s.step.wasMs < STANDS_MS && world.requireComponent(id, SteeringComponent).hasTarget;
      const hitPlayer = impactMs > 0 && !ownFault;
      if (impactMs > 0) {
        // From the cop to the player, so the dent is on the side that was hit.
        const near = Math.max(distToPlayer, 0.01);
        kin.vehicle?.applyDamageImpulse(impactMs * s.tuning.wreck.hitFactor, (player.position.x - body.position.x) / near, (player.position.z - body.position.z) / near);
      }
      p.ramCooldown = Math.max(0, p.ramCooldown - ctx.dt);

      if (escapeWaiting && i < escapeCops) continue;

      const range = escape ? s.tuning.escape.sightM : s.tuning.sight.rangeM;
      const noticeM = s.step.hunt ? s.tuning.hunt.sightM : s.tuning.notice.rangeM;
      this.look(city, p, body, player, distToPlayer < (p.chasing || p.roadblock ? range : noticeM), ctx.dt);

      if (policeImmune) {
        p.chasing = false;
        p.heatTimer = 0;
        p.searchTimer = 0;
        p.role = 'patrol';
      } else {
        if (hitPlayer) {
          if (p.chasing && impactMs > s.tuning.chase.ramMs) p.ramCooldown = s.tuning.chase.ramRecoverSec;
          if (s.nudge?.cop === id) endNudge(s);
          if (p.roadblock) s.noPinSec = s.tuning.roadblock.noPinSec;
          joinChase(p, loseAfter);
          // It knows who that was, walls or not.
          felt = true;
          s.recentImpactTimer = 5.0;
        }
        // It minds what it sees; and once they are after somebody, every cop who sees them joins in.
        if (!p.chasing && !p.roadblock && p.seesPlayer && (offends || chaseOn || s.step.hunt) && distToPlayer < noticeM) joinChase(p, loseAfter);
        if ((p.chasing || p.roadblock) && p.seesPlayer) felt = true;
      }
    }
    s.step.felt = felt;
  }

  /** Whether the player does something this step that any cop who sees it minds: far too fast for the road, or into a wall, a car or anything else. */
  private offends(city: CitySim, player: Readonly<RaycastVehicle>, speedMs: number, impacts: readonly AgentImpactEvent[]): boolean {
    const { overLimitMs, offRoadMs, bumpMs, carBumpMs } = this.state.tuning.notice;
    // One who stood still was hit, and hit nobody.
    if (this.state.step.wasMs > carBumpMs && (player.lastImpactDeltaV > bumpMs || impacts.some((hit) => hit.impactSpeed > carBumpMs))) return true;
    const limit = speedLimitAt(city.roadGraph, player.position.x, player.position.y - DEFAULT_RIDE_M, player.position.z);
    return speedMs > (limit === null ? offRoadMs : limit + overLimitMs);
  }

  /** Whether a cop sees the player, looked at every so often: near enough, and nothing solid between the two cars. */
  private look(city: CitySim, p: PoliceBrainComponent, body: Readonly<AgentPhysicsBody>, player: { position: Vec3 }, near: boolean, dt: number): void {
    const { state: s } = this;
    if (!near) {
      p.seesPlayer = false;
      p.lookSec = 0;
      return;
    }
    p.lookSec -= dt;
    if (p.lookSec > 0) return;
    p.lookSec = s.tuning.sight.checkSec;
    vec3.set(this.eye, body.position.x, body.position.y + COP_EYE_M, body.position.z);
    // From roof to roof, so nothing lower than a car is in the way.
    vec3.set(this.gaze, player.position.x - body.position.x, player.position.y - body.position.y, player.position.z - body.position.z);
    const dist = Math.hypot(this.gaze.x, this.gaze.y, this.gaze.z);
    if (dist < 1) {
      p.seesPlayer = true;
      return;
    }
    vec3.scale(this.gaze, this.gaze, 1 / dist);
    const cols = city.spatialGrid.queryRadius((body.position.x + player.position.x) / 2, (body.position.z + player.position.z) / 2, dist / 2 + 2, this.sightScratch);
    this.solid.length = 0;
    for (const c of cols) if (hidesCar(c)) this.solid.push(c);
    p.seesPlayer = raycastWorld(this.eye, this.gaze, dist, this.solid) === null;
  }
}

/** A car behind a guard rail or a lamp post is still in plain sight. */
export function hidesCar(c: StaticCollider): boolean {
  return c.kind !== 'box' || (!c.barrier && Math.max(c.max.x - c.min.x, c.max.z - c.min.z) > POST_M);
}
