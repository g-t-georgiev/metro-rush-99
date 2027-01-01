import { atHeat, createRng } from '@metro/content';
import type { ECSWorld, EntityId } from '@metro/shared';
import { roadblockAt } from '../../../game/content/policeTuning';
import { type FrontMove, meetingWith, secLeftAfterSwing, swingFromSec } from '../../../game/policeFront';
import { inTeamFrame, type TeamFrame } from '../../../game/policeTactics';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '../../components';
import { LEVEL_APART_M, type PoliceState } from '../policeState';

/** Past the player by this much, middle to middle, the meeting is over, m. */
const PASSED_M = 4;

/** Whether a car can drive straight from a cop to a place. */
type WayClear = (from: Readonly<{ x: number; y: number; z: number }>, x: number, z: number) => boolean;

/** Decides what a cop does that comes at the player from the front: across the street with time enough, else in their way. */
export class FrontDesk {
  public readonly name = 'PoliceFrontDesk';
  /** Of its own, so that it changes nothing else that is drawn. */
  private readonly random = createRng(17);
  /** Where the player is, and the way they are going or last went. */
  public readonly frame: TeamFrame = { x: 0, z: 0, dirX: 0, dirZ: 0, speedMs: 0 };

  constructor(private readonly state: PoliceState) {}

  public update(world: ECSWorld, { dt }: { dt: number }, wayClear: WayClear): void {
    const { step } = this.state;
    const { position, velocity } = step.player;
    // The way the player was going still counts while they brake for a car across their street.
    if (step.speedMs > 1) Object.assign(this.frame, { dirX: velocity.x / step.speedMs, dirZ: velocity.z / step.speedMs });
    Object.assign(this.frame, { x: position.x, z: position.z, speedMs: step.speedMs });
    const { state: s } = this;
    s.frontBlock = step.cops.some((id) => world.requireComponent(id, PoliceBrainComponent).front === 'swing');
    for (const id of step.cops) {
      const p = world.requireComponent(id, PoliceBrainComponent);
      p.frontSec += dt;
      const move = this.moveFor(world, id, p, dt, wayClear);
      if (move === p.front) continue;
      p.front = move;
      if (move === 'swing') {
        s.frontBlock = true;
        s.roadblockRestSec = Math.max(s.roadblockRestSec, roadblockAt(s.tuning, s.heatLevel).againSec);
      }
      p.frontSec = 0;
      p.frontTurning = p.frontStands = false;
    }
  }

  private moveFor(world: ECSWorld, id: EntityId, p: PoliceBrainComponent, dt: number, wayClear: WayClear): FrontMove {
    const { state: s, frame: f } = this;
    const { front } = s.tuning;
    if (!p.chasing || p.roadblock || p.wrecked || !s.step.felt || s.arresting || s.playerStands || !world.requireComponent(id, ActiveComponent).active) return 'none';
    const { position: at, velocity } = world.requireComponent(id, KinematicBodyComponent).body;
    if (Math.abs(at.y - s.step.player.position.y) > LEVEL_APART_M) return 'none';
    if (p.front === 'swing' || p.front === 'hold' || p.front === 'ram') return this.isOver(p, at) ? 'none' : p.front;
    // Heat 1 and 2 may change with every step, so it only counts for beginning.
    if (s.heatLevel < front.minHeat) return 'none';

    const m = f.speedMs < front.minPlayerMs ? null : meetingWith(f, at.x, at.z, velocity.x, velocity.z, front);
    if (!m) return 'none';
    p.frontCheckSec -= dt;
    if (p.frontCheckSec <= 0) {
      p.frontCheckSec = s.tuning.sight.checkSec;
      p.frontClear = wayClear(at, f.x, f.z);
    }
    if (!p.frontClear) return 'none';
    const left = secLeftAfterSwing(m, f.speedMs, front);
    if (left > swingFromSec(f.speedMs, front)) return 'come';
    if (left >= front.readySec && s.roadblock === null && !s.frontBlock && this.random() < atHeat(front.swingShare, s.heatLevel)) return 'swing';
    // Too late for that, or not this time.
    if (m.meetSec > front.decideSec) return left >= front.readySec ? 'hold' : 'come';
    return s.noPinSec <= 0 && p.ramCooldown <= 0 && this.random() < atHeat(front.ramShare, s.heatLevel) ? 'ram' : 'hold';
  }

  /** The player is past it, went another way or hit it, or it has waited long enough. */
  private isOver(p: Readonly<PoliceBrainComponent>, at: Readonly<{ x: number; z: number }>): boolean {
    const { front } = this.state.tuning;
    const { alongM, rightM } = inTeamFrame(this.frame, at.x, at.z);
    if (alongM < -PASSED_M || (p.frontSec > front.staySec && alongM > front.meetsM)) return true;
    if (p.front === 'ram' && p.ramCooldown > 0) return true;
    return Math.abs(rightM) > 2 * front.sideM + alongM;
  }
}
