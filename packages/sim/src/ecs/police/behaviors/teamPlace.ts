import { flatLength } from '../../../engine/math';
import { inTeamFrame, teamAim, type TeamMove, teamPlace } from '../../../game/policeTactics';
import { inTeam } from '../desks/teamDesk';
import type { PoliceDriving } from '../policeDriving';
import type { PoliceState } from '../policeState';
import type { CopTurn, PoliceBehavior } from './behavior';

/** Beside the rear wheel to within this, the cop turns in. */
const LINED_UP_M = 1.4;

/** Near the player it drives to its place in the team: behind, beside, squeezing, nudging, or in reserve (TeamDesk). */
export class TeamPlace implements PoliceBehavior {
  public readonly name = 'team-place';
  constructor(private readonly state: PoliceState, private readonly driving: PoliceDriving) {}

  /** Not where something solid is in the way. */
  public drive({ city, id, brain: p, body, chaseMs, sameLevel, toPlayerM, cornerAccel, steer, dt }: CopTurn): boolean {
    const { state: s } = this;
    if (p.front !== 'none' || !s.step.teamed || !sameLevel || !(inTeam(s, id) || toPlayerM < s.tuning.team.rangeM)) return false;
    const f = s.frame;
    const { x, y, z } = body.position;
    const ownMs = flatLength(body.velocity.x, body.velocity.z);
    const move = this.moveOf(id, p, x, z, dt);
    let aim = teamAim(f, x, z, ownMs, move, p.side, s.tuning);
    p.placeCheckSec -= dt;
    if (p.placeCheckSec <= 0) {
      p.placeCheckSec = s.tuning.sight.checkSec;
      p.placeClear = this.driving.corridorClear(city, x, y, z, aim.x, y, aim.z);
    }
    if (!p.placeClear) {
      // No room at the side: in behind the player, who fits through there.
      aim = teamAim(f, x, z, ownMs, 'follow', p.side, s.tuning);
      if (move === 'follow' || !this.driving.corridorClear(city, x, y, z, aim.x, y, aim.z)) return false;
    }
    steer.seek(aim.x, aim.z, Math.min(aim.speedMs, chaseMs), 3.6, cornerAccel);
    steer.contact = move === 'squeeze' || move === 'turnIn' ? 'wanted' : move === 'rest' ? 'avoid' : 'ignore';
    return true;
  }

  private moveOf(id: number, p: Readonly<CopTurn['brain']>, x: number, z: number, dt: number): TeamMove {
    const { state: s } = this;
    if (!inTeam(s, id)) return 'reserve';
    if (p.role === 'flanker') return s.squeezeSec > 0 ? 'squeeze' : s.squeezeRestSec > 0 ? 'rest' : 'box';
    if (s.nudge?.cop !== id) return 'follow';
    const at = inTeamFrame(s.frame, x, z);
    const place = teamPlace('lineUp', p.side, s.tuning);
    if (s.nudge.turnInSec > 0 || (Math.abs(at.alongM - place.alongM) < LINED_UP_M && Math.abs(at.rightM - place.rightM) < LINED_UP_M)) s.nudge.turnInSec += dt;
    return s.nudge.turnInSec > 0 ? 'turnIn' : 'lineUp';
  }
}
