import { createRng, DEFAULT_DIFFICULTY, type DrivingRules, PoliceTuning } from '@metro/content';
import { EntityId } from '@metro/shared';
import { AgentPhysicsBody, RaycastVehicle } from '../../engine/physics';
import { drivingRules } from '../../game/content/drivingRules';
import { policeTuningFor } from '../../game/content/policeTuning';
import { DifficultyTier } from '../../game/missions';
import type { PoliceBrainComponent } from '../components';
import { CarsOnRoad } from '../driving/carsOnRoad';
import { SurroundingsReader } from '../driving/surroundings';
import type { EscapeExit, TakenExit } from '../../game/escapeStreets';
import type { RoadTolls } from '../../game/roadRoute';
import { ChaseRoleCandidate, RoadblockSite, TeamFrame } from '../../game/policeTactics';
import { VelocityCameraFrustum } from '../../game/trafficBubble';
import { PersonOnRoad, TrafficObstacle } from '../../game/trafficRules';

/** Middle to middle, cars this far apart in height are on different levels: one on a bridge, the other under it. */
export const LEVEL_APART_M = 2.5;
/** A cop keeps its place in the team until it is this many times `team.rangeM` away. */
export const KEEPS_PLACE = 1.3;

/** A roadblock that stands ahead of the player. */
export interface ActiveRoadblock {
  site: RoadblockSite;
  cops: number[];
  /** Where each of them was put. */
  slots: readonly { x: number; z: number }[];
  /** For one round a corner, where they expect the player to turn: how far off the player was, m. */
  expectedFromM?: number;
  age: number;
}


/** What this step is about, for every police system. */
export interface PoliceStep {
  cops: readonly EntityId[];
  player: RaycastVehicle;
  playerId: EntityId;
  speedMs: number;
  /** The player's speed a step ago, before any hit that is news now. */
  wasMs: number;
  /** The escape that is running, how many cops hunt in it, and whether they still wait at its start line. For `toldSec` more they are told where the player is. */
  escape: { copCount: number; started: boolean; toldSec: number } | null;
  escapeCops: number;
  /** They look for the player, whatever they did (PoliceHuntSystem). */
  hunt: boolean;
  /** Seconds until they begin to; below 0 once they have, Infinity with nobody to look for. */
  huntInSec: number;
  waiting: boolean;
  /** Nobody minds what the player does: in a police car, or just let go. */
  immune: boolean;
  /** They do not mind how the player drives, who has just finished an event; whoever is after them already goes on. */
  grace: boolean;
  /** Seconds unseen until a cop gives up. */
  loseAfterSec: number;
  /** A cop on the chase sees the player or was rammed by them (PoliceSightSystem). */
  felt: boolean;
  /** The cops round the player have places to keep (TeamDesk). */
  teamed: boolean;
}

/**
 * What the police systems share: who is after the player, how hot the chase
 * is, where the player was last seen and who has which place round them. Each
 * system writes its own part; everyone may read. `step` holds what is worked
 * out afresh each step.
 */
export class PoliceState {
  public density = 0.75;
  private level: DifficultyTier = DEFAULT_DIFFICULTY;
  /** The police numbers for this difficulty. */
  public tuning: Readonly<PoliceTuning> = policeTuningFor(this.level);
  /** What cops mind on the road, by what they are doing. */
  public readonly rules: Record<'patrol' | 'off-duty' | 'chase' | 'hunt', DrivingRules> = { patrol: drivingRules('patrol'), 'off-duty': drivingRules('off-duty'), chase: drivingRules('chase'), hunt: drivingRules('hunt') };
  /** Picks how each roadblock stands; seeded, so runs repeat. */
  public random: () => number = createRng(1);
  public anyChasing = false;
  /** They are after the player, but none of them sees where they are. */
  public searching = false;
  /** Seconds since a cop last saw the player, and where that was and which way they went. */
  public hiddenSec = 0;
  public seenX = 0;
  public seenY = 0;
  public seenZ = 0;
  public seenVx = 0;
  public seenVz = 0;
  /** How hot the chase is: 0 is none, and `tuning.heat` says how far it can go. */
  public heatLevel = 0;
  /** How long the chase has been going on. */
  public chaseAgeSec = 0;
  /** Whether the player was told of this chase, and for how long after it another one is no news (PoliceSpottedSystem). */
  public spotted = false;
  public spottedRestSec = 0;
  /** How many cars the chase takes now, and whether there is no free one near enough to call (CallDesk). */
  public wantedCars = 0;
  public shortOfCars = false;
  /** How many operators see to this chase, 0 with none; which numbers were drawn for it, 0..1; how long until one more may come (Operators). */
  public operators = 0;
  public operatorsDrawn = 0;
  public operatorsMoreSec = 0;
  /** By which streets the player got away before, and those taken in this chase (PoliceLearnSystem). Replaced, never changed. */
  public exits: readonly EscapeExit[] = [];
  public taken: readonly TakenExit[] = [];
  /** Its clock, when it looks again, and the piece of road the player was on then. */
  public learnSec = 0;
  public streetLookSec = 0;
  public onFrom = -1;
  public onTo = -1;
  /** The junction where they decided not to count on the player's usual way; they think again at another. */
  public notAt = -1;
  /** The roadblock currently set up ahead of the player, if any. */
  public roadblock: ActiveRoadblock | null = null;
  /** A cop who came from the front stands across the street, or is about to: that counts as one too (FrontDesk). */
  public frontBlock = false;
  /** Seconds until the next one may be set up. */
  public roadblockRestSec = 4;
  /**
   * Set while an escape mission is current: this many cops hunt the player
   * from the moment the mission starts, interceptor or not.
   */
  public escape: PoliceState['step']['escape'] = null;
  /** Roads hard to get through now (PoliceJamSystem). Replaced, never changed. */
  public tolls: RoadTolls = new Map();
  /** Seconds until the next cop may be sent to cut the player off (InterceptDesk). */
  public interceptRestSec = 0;
  /** Seconds left in which nobody rams a player who just broke through one. */
  public noPinSec = 0;
  /** Who follows the player, and who boxes them in from the left and the right; -1 for nobody. */
  public tail = -1;
  public readonly boxers: [number, number] = [-1, -1];
  /** Seconds the two at the sides have been squeezing, and until they may again. */
  public squeezeSec = 0;
  public squeezeRestSec = 0;
  /** The cop trying to nudge the player's rear wheel: since when, and turning in for how long. */
  public nudge: { cop: number; ageSec: number; turnInSec: number } | null = null;
  public nudgeRestSec = 0;
  public readonly frame: TeamFrame = { x: 0, z: 0, dirX: 0, dirZ: 0, speedMs: 0 };
  /** The player is busted: every cop on the chase stands still. */
  public arresting = false;
  /** Seconds left in which nobody minds what the player does. */
  public calmSec = 0;
  /** Left of the time after an event in which they do not mind how the player drives, s; the whole of it while one is on. */
  public graceSec = 0;
  /** The player's camera, so no cop is moved into or out of view. */
  public frustum: VelocityCameraFrustum | null = null;
  public recentImpactTimer = 0;
  /** Every active AI vehicle, for a patrolling cop to queue behind (see followSpeedLimit). */
  public readonly cars = new CarsOnRoad();
  public readonly obstacles: TrafficObstacle[] = this.cars.all;
  public readonly obstacleOf: Map<number, TrafficObstacle> = this.cars.byId;
  /** What each cop sees of them; `begin` it once they were looked up anew. */
  public readonly surroundings = new SurroundingsReader();
  /** Everyone crossing a road right now. */
  public readonly crossers: PersonOnRoad[] = [];
  public readonly chaseCandidates: ChaseRoleCandidate[] = [];
  public readonly otherCopCoords: Array<{ x: number; z: number }> = [];
  /** The player has stopped, and has not driven off since; never in an escape. */
  public playerStands = false;
  /** Reset by PolicePursuitSystem before the police systems run. */
  public readonly step: PoliceStep = { cops: [], player: null!, playerId: -1, speedMs: 0, wasMs: 0, escape: null, escapeCops: 0, hunt: false, huntInSec: Infinity, waiting: false, immune: false, grace: false, loseAfterSec: 0, felt: false, teamed: false };

  /** The other cars that matter to a chasing cop in this step, from one look for everything it decides; never the player's. */
  public carsAbout(body: Readonly<AgentPhysicsBody>): readonly TrafficObstacle[] {
    return this.surroundings.carsFor(body, this.obstacles, this.tuning.ways.lookSec);
  }

  public get difficulty(): DifficultyTier {
    return this.level;
  }

  public set difficulty(tier: DifficultyTier) {
    this.level = tier;
    this.tuning = policeTuningFor(tier);
  }

  /** Ends every chase, and starts none for `sec` seconds. */
  public standDown(sec: number): void {
    this.calmSec = sec;
  }
}

/** What the tuning says about a special car; nothing for a usual one. */
export function reserveUnit(s: Readonly<PoliceState>, p: Readonly<PoliceBrainComponent>): PoliceTuning['reserve']['units'][number] | undefined {
  return p.reserve ? s.tuning.reserve.units.find((u) => u.prefab === p.reserve) : undefined;
}

/** Has a cop who was just put on the chase begin it afresh, to give up `loseAfterSec` after nobody sees the player any more. */
export function joinChase(p: PoliceBrainComponent, loseAfterSec: number): void {
  p.heatTimer = loseAfterSec;
  replan(p);
}

/** Has a cop look and pick its way afresh. */
export function replan(p: PoliceBrainComponent): void {
  p.route.length = 0;
  p.lookIn = [];
  p.gapPart = 'none';
  p.jamSec = 0;
  p.goingX = p.goingZ = p.turnSec = 0;
  p.replanSec = p.sightCheckSec = p.lookSec = 0;
}
