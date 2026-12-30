import { ECSWorld, System, SystemContext } from '@metro/shared';
import { computeHeatLevel } from '../../game/policeTactics';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, VehicleInputComponent } from '../components';
import type { PoliceControlRoom } from './policeControlRoom';
import { KEEPS_PLACE, LEVEL_APART_M, PoliceState, reserveUnit } from './policeState';

/** Keeps a chase going or ends it: what one cop sees the others know, with nobody seeing the player the clock runs, and the heat grows with the chase. */
export class PoliceHeatSystem extends System {
  public readonly name = 'PoliceHeatSystem';

  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { state: s } = this;
    const { cops, player, playerId, speedMs: playerSpeed, escape, escapeCops, waiting: escapeWaiting, immune: policeImmune, loseAfterSec: loseAfter, felt } = s.step;
    s.chaseCandidates.length = 0;
    // One cop who sees the player tells the others; with nobody seeing them, the clock runs.
    // A chase starts from where the player is then, seen or not.
    if (escape) escape.toldSec = felt ? 0 : Math.max(0, escape.toldSec - ctx.dt);
    const known = felt || (escape !== null && escape.toldSec > 0);
    if (known || !s.anyChasing) {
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
          if (known) {
            p.heatTimer = Math.max(p.heatTimer, loseAfter);
            p.searchLeg = 0;
            if (!escape && distToPlayer > s.tuning.sight.dropOutM) {
              this.control.endChase(world, id, 'too-far');
              p.heatTimer = 0;
            }
          } else {
            p.heatTimer = Math.max(0, Math.min(p.heatTimer, loseAfter) - ctx.dt);
            if (p.heatTimer <= 0) {
              this.control.endChase(world, id, 'lost');
              p.searchTimer = s.tuning.lose.lingerSec;
            }
          }
        }
        if (p.chasing && !p.roadblock) {
          // One on another level is out of the team's reach, however near on the map.
          const reachM = distToPlayer + (Math.abs(player.position.y - position.y) > LEVEL_APART_M ? s.tuning.team.rangeM * KEEPS_PLACE : 0);
          s.chaseCandidates.push({ id, dist: reachM, inSight: p.playerInSight, wants: reserveUnit(s, p)?.place });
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
      s.chaseAgeSec += ctx.dt;
    } else {
      s.chaseAgeSec = Math.max(0, s.chaseAgeSec - ctx.dt * 2.5);
    }
    // One still on its way from far off does not make the chase hotter.
    const close = escape ? s.chaseCandidates.length : s.chaseCandidates.filter((c) => c.dist < s.tuning.catchUp.maxM).length;
    s.heatLevel = policeImmune || s.chaseCandidates.length === 0
      ? 0
      : computeHeatLevel(Math.max(1, close), s.chaseAgeSec, playerSpeed, s.recentImpactTimer > 0, s.tuning.heat);
  }
}
