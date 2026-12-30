/** What a police car is there for: drive its rounds, wait at the curb, go after the player, stand in a roadblock, or look for a player who hides. */
export type PoliceJob = 'patrol' | 'wait' | 'chase' | 'block' | 'search';

/** Why a car got another job. */
export type PoliceReason =
  /** It saw what the player did, or was hit by them. */
  | 'seen' | 'hit'
  /** Called from where it was, brought from a street nearby, or a special car that a hot chase brings. */
  | 'called' | 'brought' | 'special'
  /** An escape begins, or another event. */
  | 'escape' | 'event'
  /** For a roadblock; on a street by which the player got away before. */
  | 'block' | 'block-known'
  /** The player is past its roadblock, or that is over. */
  | 'passed' | 'lifted'
  /** Somebody reported a player who hides; the search is over. */
  | 'tip' | 'called-off'
  /** It gave up: nobody sees the player, it is too far behind, or enough others are on them. */
  | 'lost' | 'too-far' | 'enough'
  | 'wrecked'
  /** Nobody is to mind the player for now. */
  | 'stand-down'
  /** Its turn to wait at the curb, or to drive on. */
  | 'curb' | 'drive-on';

/** A place on the map, and the junction nearest to it by road; -1 where there is none. */
export interface PolicePlace {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly node: number;
}

/** What a unit is told to do. Never changed, only replaced, as rewinds keep it; only `PoliceControlRoom` gives one. */
export interface PoliceOrder {
  readonly job: PoliceJob;
  /** What it goes on with once its roadblock is lifted. */
  readonly then: 'patrol' | 'chase';
  readonly why: PoliceReason;
  /** Where to: the roadblock, the reported place, the place at the curb. */
  readonly to: PolicePlace | null;
}

export const FIRST_ORDER: PoliceOrder = { job: 'patrol', then: 'patrol', why: 'drive-on', to: null };
