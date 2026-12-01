import { EntityId } from '@metro/shared';

/**
 * ECS events (per fixed step, double-buffered by `world.events`). These are
 * internal to the simulation; anything the UI needs goes out on the GameEvents
 * bus instead.
 */

/** The player's car hit an AI body this step. */
export class AgentImpactEvent {
  public static readonly typeName = 'AgentImpactEvent';
  constructor(
    public readonly entity: EntityId,
    /** Closing speed along the contact normal, m/s. */
    public readonly impactSpeed: number,
  ) {}
}
