import { EntityId } from '@metro/shared';

/**
 * ECS events (per fixed step, double-buffered by `world.events`). These are
 * internal to the simulation; anything the UI needs goes out on the GameEvents
 * bus instead.
 */

/** A civilian driver honked this step. Played by the game world, louder the nearer it is. */
export class HonkEvent {
  public static readonly typeName = 'HonkEvent';
  constructor(
    public readonly entity: EntityId,
    public readonly x: number,
    public readonly z: number,
    /** 1 for a car; lower for a bus. */
    public readonly pitch: number,
    public readonly y = 0,
    /** Which way the car faces, so who it is honking at; missing is everyone near. */
    public readonly headingRad?: number,
  ) {}
}

/** A pedestrian cried out this step. Played by the game world, where they are. */
export class ShoutEvent {
  public static readonly typeName = 'ShoutEvent';
  constructor(
    public readonly entity: EntityId,
    public readonly x: number,
    public readonly y: number,
    public readonly z: number,
    /** Sound id. */
    public readonly sound: string,
    public readonly pitch: number,
    /** They had to leap for it. */
    public readonly loud: boolean,
  ) {}
}

/** The player's car hit an AI body this step. */
export class AgentImpactEvent {
  public static readonly typeName = 'AgentImpactEvent';
  constructor(
    public readonly entity: EntityId,
    /** Closing speed along the contact normal, m/s. */
    public readonly impactSpeed: number,
  ) {}
}

/** Two AI cars hit each other this step hard enough to hear. Played by the game world where it happened. */
export class AgentCrashEvent {
  public static readonly typeName = 'AgentCrashEvent';
  constructor(
    public readonly x: number,
    public readonly y: number,
    public readonly z: number,
    /** Closing speed along the contact normal, m/s. */
    public readonly impactSpeed: number,
  ) {}
}

/** An AI car knocked a street prop flying this step. */
export class AgentPropSmashEvent {
  public static readonly typeName = 'AgentPropSmashEvent';
  constructor(
    public readonly x: number,
    public readonly y: number,
    public readonly z: number,
  ) {}
}

/** A cop has just begun a chase: the one nearest to the player, and where it is. */
export class PoliceSpottedEvent {
  public static readonly typeName = 'PoliceSpottedEvent';
  constructor(
    public readonly entity: number,
    public readonly x: number,
    public readonly y: number,
    public readonly z: number,
  ) {}
}

/** What the police radio tells: one more car is sent, a roadblock is set up (maybe on a street the player got away by before), they lost sight of the player, or somebody reports one who hides. */
export type PoliceRadioKind = 'sent' | 'special' | 'block' | 'block-known' | 'lost' | 'tip' | 'air' | 'air-lost' | 'air-home';

/** The police said something over the radio this step. */
export class PoliceRadioEvent {
  public static readonly typeName = 'PoliceRadioEvent';
  constructor(
    public readonly kind: PoliceRadioKind,
    /** Where the car or the roadblock is, or where the player was last seen. */
    public readonly x: number,
    public readonly z: number,
  ) {}
}
