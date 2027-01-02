import { flatLength } from '../../../engine/math';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '../../components';
import type { PoliceState } from '../policeState';
import type { CopTurn, PoliceBehavior } from './behavior';

/** It rolls back no faster than this to leave a gap, m/s. */
const BACK_OFF_MS = 1.2;
/** Another cop this near the line to the player is in the way. */
const COP_QUEUE_WIDTH_M = 2.6;
/** A cop has the player ahead of its nose from this cosine up. */
const NOSE_TO_COS = 0.5;

/** Round a car that stands still they stop and wait, with a gap left to drive off through; in an escape they go for it. */
export class HoldBeside implements PoliceBehavior {
  public readonly name = 'hold-beside';
  constructor(private readonly state: PoliceState) {}

  public drive(cop: CopTurn): boolean {
    const { state: s } = this;
    const { brain: p } = cop;
    const { bust } = s.tuning;
    cop.roomM = s.playerStands && cop.sameLevel ? this.roomToPlayer(cop) : Infinity;
    // Once there it stays, until the player drives off or is well clear.
    p.holding = s.playerStands && cop.sameLevel && cop.roomM < (p.holding ? bust.rangeM - bust.pullUpM : 0);
    if (!s.arresting && !p.holding) return false;
    this.hold(cop);
    return true;
  }

  /** Meters a cop can still drive toward a player who stands still: up to them, or to the cop who got there before it. */
  private roomToPlayer({ world, id: me, brain, body, toPlayerM: dist }: CopTurn): number {
    const { bust } = this.state.tuning;
    const { cops, player: { position: player } } = this.state.step;
    let room = dist - bust.pullUpM;
    if (dist > bust.brakeFromM) return room;
    const toX = (player.x - body.position.x) / dist;
    const toZ = (player.z - body.position.z) / dist;
    const goesIn = brain.gapPart === 'enter';
    for (const id of cops) {
      if (id === me || !world.requireComponent(id, ActiveComponent).active) continue;
      // Who waits outside a gap is not beside the player: the one who drives in goes past.
      if (goesIn && world.requireComponent(id, PoliceBrainComponent).gapPart === 'wait') continue;
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      const dx = position.x - body.position.x;
      const dz = position.z - body.position.z;
      const along = dx * toX + dz * toZ;
      if (along <= 0 || along > dist || Math.abs(dx * toZ - dz * toX) > COP_QUEUE_WIDTH_M) continue;
      room = Math.min(room, along - bust.pullUpM);
    }
    return room;
  }

  private hold({ body, kin, steer, toPlayerM: dist }: CopTurn): void {
    const { state: s } = this;
    const { position: player } = s.step.player;
    steer.stop();
    if (s.arresting || dist >= s.tuning.bust.backOffM || dist < 0.1) return;
    const ahead = (-Math.sin(body.headingRad) * (player.x - body.position.x) - Math.cos(body.headingRad) * (player.z - body.position.z)) / dist;
    // Only as fast as it can stop by itself: a car told to wait does not brake while rolling back.
    if (ahead < NOSE_TO_COS || flatLength(body.velocity.x, body.velocity.z) > BACK_OFF_MS) return;
    steer.seek(player.x, player.z, 1, 3.2);
    kin.reverseSec = Math.max(kin.reverseSec, 0.1);
  }
}
