import type { ECSWorld, EntityId } from '@metro/shared';
import { Vec3 } from '../../../engine/math';
import { ChaseRoleCandidate, inTeamFrame, teamPlace } from '../../../game/policeTactics';
import { KinematicBodyComponent, PoliceBrainComponent } from '../../components';
import { KEEPS_PLACE, PoliceState } from '../policeState';

/** Boxers this near their places have the player between them. */
const IN_PLACE_M = 2.5;

/** Decides how the cops round a fast player work together: one behind, one on either side, the rest in reserve, and when they squeeze or nudge. */
export class TeamDesk {
  public readonly name = 'PoliceTeamDesk';
  constructor(private readonly state: PoliceState) {}

  public update(world: ECSWorld, ctx: { dt: number }): void {
    const { state: s } = this;
    s.step.teamed = s.step.felt && this.gather(world, s.step.player, s.step.speedMs, ctx.dt);
    if (s.step.teamed) return;
    s.squeezeSec = 0;
    s.nudge = null;
    s.tail = s.boxers[0] = s.boxers[1] = -1;
  }

  /** Has the cops round the player work together, if the chase is hot and fast enough: who boxes in from where, and when to squeeze or nudge. */
  private gather(world: ECSWorld, player: { position: Vec3; velocity: Vec3 }, speed: number, dt: number): boolean {
    const { state: s } = this;
    s.squeezeRestSec = Math.max(0, s.squeezeRestSec - dt);
    s.nudgeRestSec = Math.max(0, s.nudgeRestSec - dt);
    if (s.heatLevel < s.tuning.team.minHeat || speed < s.tuning.team.minSpeedMs || s.arresting) return false;
    const f = s.frame;
    f.x = player.position.x;
    f.z = player.position.z;
    f.dirX = player.velocity.x / speed;
    f.dirZ = player.velocity.z / speed;
    f.speedMs = speed;

    // Everyone keeps their job until they fall away: the nearest cop changes all the time while they jostle for places.
    // Whoever still comes toward the player, or cuts them off, joins them once they are past.
    const near = s.chaseCandidates.filter((c) => c.dist < s.tuning.team.rangeM && isFree(world.requireComponent(c.id, PoliceBrainComponent))).sort((a, b) => a.dist - b.dist);
    const stays = (id: number): boolean => s.chaseCandidates.some((c) => c.id === id && c.dist < s.tuning.team.rangeM * KEEPS_PLACE) && world.requireComponent(id, PoliceBrainComponent).outSec <= 0;
    this.letSpecialsIn(world, near);
    // With nobody in reserve one from the side drops back: somebody has to follow.
    if (!stays(s.tail)) s.tail = (near.find((c) => c.id !== s.boxers[0] && c.id !== s.boxers[1]) ?? near[0])?.id ?? -1;
    for (const k of [0, 1] as const) if (s.boxers[k] === s.tail || !stays(s.boxers[k])) s.boxers[k] = -1;
    for (const { id } of near) {
      if (id === s.tail || id === s.boxers[0] || id === s.boxers[1]) continue;
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      // The side it is on, if that is free.
      const side = inTeamFrame(f, position.x, position.z).rightM < 0 ? 0 : 1;
      if (s.boxers[side] < 0) s.boxers[side] = id;
      else if (s.boxers[1 - side] < 0) s.boxers[1 - side] = id;
    }
    if (s.tail >= 0) world.requireComponent(s.tail, PoliceBrainComponent).role = 'primary';
    let inPlace = 0;
    for (const k of [0, 1] as const) {
      const id = s.boxers[k];
      if (id < 0) continue;
      const p = world.requireComponent(id, PoliceBrainComponent);
      p.role = 'flanker';
      p.side = k === 0 ? -1 : 1;
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      const at = inTeamFrame(f, position.x, position.z);
      const place = teamPlace('box', p.side, s.tuning);
      if (Math.abs(at.alongM - place.alongM) < IN_PLACE_M && Math.abs(at.rightM - place.rightM) < IN_PLACE_M) inPlace++;
    }
    if (s.squeezeSec > 0) {
      s.squeezeSec += dt;
      if (inPlace === 0 || s.squeezeSec > s.tuning.team.squeezeSec) {
        s.squeezeSec = 0;
        s.squeezeRestSec = s.tuning.team.squeezeAgainSec;
      }
    } else if (inPlace === 2 && s.squeezeRestSec <= 0 && s.noPinSec <= 0) {
      s.squeezeSec = dt;
    }

    if (s.nudge) {
      s.nudge.ageSec += dt;
      if (s.nudge.cop !== s.tail || s.nudge.ageSec > s.tuning.nudge.maxSec || s.nudge.turnInSec > s.tuning.nudge.turnInSec) endNudge(s);
    } else if (s.tail >= 0 && s.nudgeRestSec <= 0 && s.squeezeSec === 0 && s.noPinSec <= 0) {
      const { position } = world.requireComponent(s.tail, KinematicBodyComponent).body;
      const at = inTeamFrame(f, position.x, position.z);
      if (at.alongM < 0 && at.alongM > -s.tuning.team.followM * 1.6) {
        world.requireComponent(s.tail, PoliceBrainComponent).side = at.rightM > 0 ? 1 : -1;
        s.nudge = { cop: s.tail, ageSec: 0, turnInSec: 0 };
      }
    }
    return true;
  }

  /** A special car near the player takes the place it is made for, unless another special one has it; the usual car there waits its turn. */
  private letSpecialsIn(world: ECSWorld, near: readonly ChaseRoleCandidate[]): void {
    const { state: s } = this;
    const taken = (id: number) => id >= 0 && s.chaseCandidates.some((c) => c.id === id && c.wants);
    for (const { id, wants } of near) {
      if (!wants || inTeam(s, id)) continue;
      if (wants === 'behind') {
        if (!taken(s.tail)) s.tail = id;
        continue;
      }
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      const side = inTeamFrame(s.frame, position.x, position.z).rightM < 0 ? 0 : 1;
      const k = !taken(s.boxers[side]) ? side : 1 - side;
      if (!taken(s.boxers[k])) s.boxers[k] = id;
    }
  }
}

/** One who comes at the player from the front, or stands in their way, has something else to do, and one who was stuck is given nothing for now. */
function isFree({ front, cutNode, outSec }: Readonly<PoliceBrainComponent>): boolean {
  return front === 'none' && cutNode < 0 && outSec <= 0;
}

/** Whether a cop has a place of its own round the player. */
export function inTeam(s: Readonly<PoliceState>, id: EntityId): boolean {
  return id === s.tail || id === s.boxers[0] || id === s.boxers[1];
}

export function endNudge(s: PoliceState): void {
  s.nudge = null;
  s.nudgeRestSec = s.tuning.nudge.againSec;
}
