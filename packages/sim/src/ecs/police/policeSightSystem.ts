import { ECSWorld, System, SystemContext } from '@metro/shared';
import { clamp, vec3, Vec3 } from '../../engine/math';
import { AgentPhysicsBody, raycastWorld, StaticCollider } from '../../engine/physics';
import { CitySim } from '../../game/citySim';
import { impactSpeed } from '../aiSystems';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '../components';
import { AgentImpactEvent } from '../events';
import { CityResource } from '../resources';
import { PoliceState } from './policeState';
import { endNudge } from './policeTeamSystem';

/** From here a driver looks out, above the middle of the car. */
const COP_EYE_M = 0.8;

/** What each cop sees and feels: whether the player is in its sight, whether they rammed it, and whether what they do is worth a chase. */
export class PoliceSightSystem extends System {
  public readonly name = 'PoliceSightSystem';
  private readonly eye = vec3.create();
  private readonly gaze = vec3.create();
  private readonly sightScratch: StaticCollider[] = [];

  constructor(private readonly state: PoliceState) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { state: s } = this;
    const { cops, player, speedMs: playerSpeed, escape, escapeCops, waiting: escapeWaiting, immune: policeImmune, loseAfterSec: loseAfter } = s.step;
    const { city } = world.requireResource(CityResource);
    // Being rammed (last step) puts a cop on the player's tail.
    const impacts = world.events.read(AgentImpactEvent);
    const activeQuota = Math.max(escapeCops, Math.round(cops.length * clamp(s.density, 0, 1)));
    let felt = false;
    s.otherCopCoords.length = 0;
    for (let i = 0; i < cops.length; i++) {
      const id = cops[i];
      const p = world.requireComponent(id, PoliceBrainComponent);
      const state = world.requireComponent(id, ActiveComponent);
      state.active = i < activeQuota;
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
      const hitPlayer = impactMs > 0;
      if (hitPlayer) kin.vehicle?.applyDamageImpulse(impactMs * s.tuning.wreck.hitFactor);
      p.ramCooldown = Math.max(0, p.ramCooldown - ctx.dt);

      if (escapeWaiting && i < escapeCops) continue;

      const range = escape ? s.tuning.escape.sightM : s.tuning.sight.rangeM;
      this.look(city, p, body, player, distToPlayer < (p.chasing || p.roadblock ? range : s.tuning.notice.rangeM), ctx.dt);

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
          p.chasing = true;
          p.roadblock = false;
          p.heatTimer = loseAfter;
          // It knows who that was, walls or not.
          felt = true;
          s.recentImpactTimer = 5.0;
        }
        const reckless = playerSpeed > s.tuning.notice.speedMs || player.lastImpactDeltaV > s.tuning.notice.bumpMs;
        if (!p.chasing && !p.roadblock && p.seesPlayer && reckless && distToPlayer < s.tuning.notice.rangeM) {
          p.chasing = true;
          p.heatTimer = loseAfter;
        }
        if ((p.chasing || p.roadblock) && p.seesPlayer) felt = true;
      }
    }
    s.step.felt = felt;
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
    vec3.set(this.gaze, player.position.x - body.position.x, player.position.y - body.position.y, player.position.z - body.position.z);
    const dist = Math.hypot(this.gaze.x, this.gaze.y, this.gaze.z);
    if (dist < 1) {
      p.seesPlayer = true;
      return;
    }
    vec3.scale(this.gaze, this.gaze, 1 / dist);
    const cols = city.spatialGrid.queryRadius((body.position.x + player.position.x) / 2, (body.position.z + player.position.z) / 2, dist / 2 + 2, this.sightScratch);
    p.seesPlayer = raycastWorld(this.eye, this.gaze, dist, cols) === null;
  }
}
