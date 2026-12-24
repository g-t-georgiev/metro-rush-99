import { ECSWorld, System, SystemContext } from '@metro/shared';
import { computeHeatLevel } from '../../game/policeTactics';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, VehicleInputComponent } from '../components';
import { KEEPS_PLACE, LEVEL_APART_M, PoliceState } from './policeState';

/** Keeps a chase going or ends it: what one cop sees the others know, with nobody seeing the player the clock runs, and the heat grows with the chase. */
export class PoliceHeatSystem extends System {
  public readonly name = 'PoliceHeatSystem';
  private chaseAgeSec = 0;

  constructor(private readonly state: PoliceState) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { state: s } = this;
    const { cops, player, playerId, speedMs: playerSpeed, escape, escapeCops, waiting: escapeWaiting, immune: policeImmune, loseAfterSec: loseAfter, felt } = s.step;
    s.chaseCandidates.length = 0;
    // One cop who sees the player tells the others; with nobody seeing them, the clock runs.
    // A chase starts from where the player is then, seen or not.
    if (felt || !s.anyChasing) {
      s.hiddenSec = 0;
      s.seenX = player.position.x;
      s.seenY = player.position.y;
      s.seenZ = player.position.z;
      s.seenVx = player.velocity.x;
      s.seenVz = player.velocity.z;
    } else {
      s.hiddenSec += ctx.dt;
    }
    for (let i = 0; i < cops.length; i++) {
      const id = cops[i];
      const p = world.requireComponent(id, PoliceBrainComponent);
      if (!world.requireComponent(id, ActiveComponent).active || p.wrecked || (escapeWaiting && i < escapeCops)) continue;
      if (!policeImmune) {
        const { position } = world.requireComponent(id, KinematicBodyComponent).body;
        const distToPlayer = Math.hypot(player.position.x - position.x, player.position.z - position.z);
        if (p.chasing) {
          p.offRoute = true;
          if (felt) {
            p.heatTimer = Math.max(p.heatTimer, loseAfter);
            p.searchLeg = 0;
            if (!escape && distToPlayer > s.tuning.sight.dropOutM) {
              p.chasing = false;
              p.heatTimer = 0;
            }
          } else {
            p.heatTimer = Math.max(0, Math.min(p.heatTimer, loseAfter) - ctx.dt);
            if (p.heatTimer <= 0) {
              p.chasing = false;
              p.searchTimer = s.tuning.lose.lingerSec;
            }
          }
        }
        if (p.chasing && !p.roadblock) {
          // One on another level is out of the team's reach, however near on the map.
          const reachM = distToPlayer + (Math.abs(player.position.y - position.y) > LEVEL_APART_M ? s.tuning.team.rangeM * KEEPS_PLACE : 0);
          s.chaseCandidates.push({ id, dist: reachM, inSight: p.playerInSight });
        } else if (p.roadblock) {
          p.role = 'blocker';
        } else {
          p.role = 'patrol';
        }
      }
    }

    // Shoved along by a cop, a car nobody drives still counts as standing.
    const pedals = world.getComponent(playerId, VehicleInputComponent)?.inputs;
    const driving = pedals !== undefined && (pedals.throttle > 0.1 || (pedals.brake > 0.1 && player.forwardSpeedMs < 0));
    s.playerStands = !escape && (playerSpeed < s.tuning.bust.speedMs || (s.playerStands && !driving));

    if (s.chaseCandidates.length > 0 && !policeImmune) {
      this.chaseAgeSec += ctx.dt;
    } else {
      this.chaseAgeSec = Math.max(0, this.chaseAgeSec - ctx.dt * 2.5);
    }
    s.heatLevel = policeImmune
      ? 0
      : computeHeatLevel(s.chaseCandidates.length, this.chaseAgeSec, playerSpeed, s.recentImpactTimer > 0, s.tuning.heat);
  }
}
