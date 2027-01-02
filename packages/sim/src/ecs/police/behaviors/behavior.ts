import type { ECSWorld, EntityId } from '@metro/shared';
import type { AgentPhysicsBody } from '../../../engine/physics';
import type { CitySim } from '../../../game/citySim';
import type { Help } from '../../../game/help';
import type { KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '../../components';

/** One cop's turn in a step: who it is, and what every behavior asks about first. */
export interface CopTurn {
  readonly world: ECSWorld;
  readonly city: CitySim;
  readonly id: EntityId;
  /** Its place among the cops. */
  readonly index: number;
  readonly brain: PoliceBrainComponent;
  readonly kin: KinematicBodyComponent;
  readonly body: AgentPhysicsBody;
  readonly steer: SteeringComponent;
  readonly cornerAccel: number;
  /** Neither above nor below the player: else it has to come round by road first. */
  readonly sameLevel: boolean;
  readonly toPlayerM: number;
  /** Near them, with nothing in between. */
  readonly straight: boolean;
  /** More from its car, far behind the player. */
  readonly help: Help;
  /** What its car is good for on a chase, m/s, and with the heat, a slipstream and that help. */
  readonly baseMs: number;
  readonly chaseMs: number;
  /** How far it can drive up to a player who stands still, m (HoldBeside). */
  roomM: number;
  readonly dt: number;
  readonly elapsedTime: number;
}

/**
 * One thing a cop can do. A job is a list of these, the most pressing first:
 * each cop does the first that fits. Who gets which part is for the desks.
 */
export interface PoliceBehavior {
  readonly name: string;
  /** Before the first cop's turn in a step. */
  begin?(world: ECSWorld): void;
  /** Sets where the cop goes and returns true, or leaves it to the next. */
  drive(cop: CopTurn): boolean;
}

/** Does the first thing on the list that fits. */
export function driveBy(behaviors: readonly PoliceBehavior[], cop: CopTurn): boolean {
  for (const b of behaviors) if (b.drive(cop)) return true;
  return false;
}
