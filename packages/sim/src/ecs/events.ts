import type { RadioKind } from '@metro/content';
import { EntityId } from '@metro/shared';
import type { PoliceJob, PolicePlace, PoliceReason } from '../game/policeOrders';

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

/** The control room gave a police car another job, or sent it somewhere else. */
export class PoliceOrderEvent {
  public static readonly typeName = 'PoliceOrderEvent';
  public readonly kind = 'order';
  constructor(
    public readonly entity: EntityId,
    /** Its number, the same as long as the city stands. */
    public readonly unit: number,
    public readonly from: PoliceJob,
    public readonly job: PoliceJob,
    public readonly why: PoliceReason,
    /** Where the car is. */
    public readonly at: PolicePlace,
    /** Where it is sent, if to a place. */
    public readonly to: PolicePlace | null,
  ) {}
}

/** What is reported to the control room: a car was hit or wrecked, or goes to cut the player off, nobody sees the player, they do again or gave up, a witness saw one who hides, and what the helicopter does. */
export type PoliceReportKind = 'hit' | 'cut-off' | 'stuck' | 'wrecked' | 'lost' | 'found' | 'gave-up' | 'tip' | 'air' | 'air-lost' | 'air-home' | 'operator' | 'full';

export class PoliceReportEvent {
  public static readonly typeName = 'PoliceReportEvent';
  constructor(
    public readonly kind: PoliceReportKind,
    /** The number of the car it is about; 0 for none. */
    public readonly unit: number,
    public readonly at: PolicePlace,
  ) {}
}

export interface RadioPlace {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A police car on the radio, as it is while the line is said: its number, its vehicle if it is a special one (else empty), where it is and how it moves. */
export interface RadioUnit extends RadioPlace {
  readonly no: number;
  readonly special: string;
  readonly vx: number;
  readonly vz: number;
}

/** A line over the police radio: a call, or what the other side answers to the last one. */
export class PoliceRadioEvent {
  public static readonly typeName = 'PoliceRadioEvent';
  constructor(
    public readonly kind: RadioKind,
    public readonly part: 'call' | 'answer',
    /** The car it is about, or null. */
    public readonly unit: RadioUnit | null,
    /** The roadblock, or where the player is or was last seen. */
    public readonly place: RadioPlace | null,
    /** The player, for who sees them. */
    public readonly suspect: (RadioPlace & { readonly vx: number; readonly vz: number }) | null,
  ) {}
}
