import type { Contact } from './driving/wayChooser';
import { PEOPLE_TUNING } from '../game/content/peopleTuning';
import type { RoutePoint } from '../game/roadRoute';
import type { CarClass, DriverMood, RacerCharacter, TrafficProfile } from '@metro/content';
import { Component, type EntityId } from '@metro/shared';
import type { DriveInputs } from '../engine/input/types';
import { quat, Quat, vec3, Vec3 } from '../engine/math';
import { AgentPhysicsBody, RaycastVehicle } from '../engine/physics';
import { TransformNode } from '../engine/scene';
import type { CityRoadNode } from '../game/cityBake';
import type { FrontMove } from '../game/policeFront';
import type { LaneSide } from '../game/turnLanes';
import { FIRST_ORDER, type PoliceOrder } from '../game/policeOrders';
import type { CrosswalkSpan } from '../game/crosswalks';
import { racerCharacter } from '../game/content/racerCharacters';
import { USUAL_MOOD } from '../game/content/driverMoods';
import { DEFAULT_TRAFFIC_PROFILE } from '../game/content/trafficProfiles';
import { createHonkState, HonkState } from '../game/honkRules';
import type { GateProgress } from '../game/raceGates';
import type { Help } from '../game/help';
import type { RivalRank } from '../game/raceSetup';
import { VehicleArchetypeId } from '../game/vehicles';
import type { StandoffDriver } from './rivals/standoff';
import type { RouteDriver } from './routeKeeper';

export class TransformComponent extends Component {
  public static override readonly typeName = 'TransformComponent';
  public readonly position: Vec3 = vec3.create();
  public readonly prevPosition: Vec3 = vec3.create();
  public readonly rotation: Quat = quat.identity();
  public readonly prevRotation: Quat = quat.identity();
  public readonly node: TransformNode = new TransformNode();
}

export class VehicleInputComponent extends Component {
  public static override readonly typeName = 'VehicleInputComponent';
  public inputs: DriveInputs = {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
  };
}

/** The car a player drives: its physics body. What it looks like is `PlayerVisualComponent`, on the client only. */
export class PlayerVehicleComponent extends Component {
  public static override readonly typeName = 'PlayerVehicleComponent';
  /**
   * Where the car is drawn relative to where it is, after a server correction
   * moved it: shrinks to nothing in a fraction of a second, so the car glides
   * onto its corrected path instead of jumping.
   */
  public readonly renderOffset: Vec3 = vec3.create();
  public readonly renderTurn: Quat = quat.identity();
  constructor(public readonly vehicle: RaycastVehicle) {
    super();
  }
}

/** A driver who gets the pull of a car ahead: whose share of it, and how much it has built up. */
export class SlipstreamComponent extends Component {
  public static override readonly typeName = 'SlipstreamComponent';
  /** 0 none, 1 all of it. */
  public tow = 0;

  constructor(public readonly driver: 'player' | 'racers' | 'police') {
    super();
  }
}

/**
 * A simple kinematic body for AI vehicles (no suspension sim). Positions are
 * integrated by AgentLocomotion; brains only decide where to go and how fast.
 */
export class KinematicBodyComponent extends Component {
  public static override readonly typeName = 'KinematicBodyComponent';
  /** Pose at the start of the last fixed step, for interpolating between steps when rendering. */
  public prevX: number;
  public prevZ: number;
  public prevHeadingRad: number;
  /** Seconds the body has been pinned (asked to drive, barely moving); see AgentLocomotionSystem. */
  public wedgedSec = 0;
  /** Seconds left backing out after being pinned against a wall. */
  public reverseSec = 0;
  /** How fast it backs then, m/s (a body without a car of its own). */
  public reverseMs = REVERSE_MS;
  /**
   * The body's pose as its car left it at the end of the last step. A body
   * moved further than collisions could, or turned, was put somewhere on
   * purpose (respawn, roadblock, race grid) and its car goes there too.
   */
  public syncedX: number;
  public syncedZ: number;
  public syncedHeadingRad: number;
  /** True when `vehicle` was borrowed from `VehiclePhysicsPool` and should be returned on demotion. */
  public pooledPhysics = false;
  /**
   * The car under this body: driven with the player's own physics. Without
   * one (kinematic traffic, distant roamers, bare bodies) the body moves
   * via lightweight spline/ground-clamped steering until promoted.
   */
  constructor(
    public readonly body: AgentPhysicsBody,
    public vehicle: RaycastVehicle | null = null,
  ) {
    super();
    this.prevX = body.position.x;
    this.prevZ = body.position.z;
    this.prevHeadingRad = body.headingRad;
    this.syncedX = body.position.x;
    this.syncedZ = body.position.z;
    this.syncedHeadingRad = body.headingRad;
    vehicle?.reset(body.position.x, body.position.y, body.position.z, body.headingRad);
  }

  /** Record the current pose as the start of this step. */
  public capturePrev(): void {
    this.prevX = this.body.position.x;
    this.prevZ = this.body.position.z;
    this.prevHeadingRad = this.body.headingRad;
  }
}

/** Whether a pooled entity is currently simulated and drawn (density sliders toggle it). */
export class ActiveComponent extends Component {
  public static override readonly typeName = 'ActiveComponent';
  public active = true;
  constructor(active = true) {
    super();
    this.active = active;
  }
}

/**
 * Where an AI body wants to go this step. Brains write it; AgentLocomotionSystem
 * reads it and moves the body. With no target the body coasts to a stop.
 */
export type AiSteeringMode = 'physics' | 'assisted';

/** A turn a driver signals: -1 left, 1 right, 0 none, 2 both sides (hazards). */
export type TurnSignal = -1 | 0 | 1 | 2;

/** How fast a car that is wedged somewhere backs out, m/s. */
export const REVERSE_MS = 7;

export class SteeringComponent extends Component {
  public static override readonly typeName = 'SteeringComponent';
  public hasTarget = false;
  public targetX = 0;
  public targetZ = 0;
  public targetSpeed = 0;
  /** Max yaw rate in rad/s (a body without a car of its own turns at this rate). */
  public turnRate = 2.8;
  /** The point after the target, when the brain knows it: a car slows for that corner in time. */
  public hasNext = false;
  public nextX = 0;
  public nextZ = 0;
  /** The target is a point on a racing line, whose speed already allows for its bends. */
  public onLine = false;
  /** Sideways grip a car's driver uses in corners, m/s² (see aiDriver.ts). */
  public cornerAccel = 6.5;
  /** 'physics' drives pure vehicle dynamics; 'assisted' adds mild lateral stabilization for low difficulty / distant LODs. */
  public steeringMode: AiSteeringMode = 'physics';
  /** Throttle/shift modulation scalar (<= 1.0 when visible; up to 1.08 in slipstream draft). */
  public throttleScale = 1;
  /** Times its car's engine power and grip (`game/help.ts`): more than 1 only far behind, where the player cannot see it. */
  public engineBoost = 1;
  public gripBoost = 1;
  /** The turn it signals; set after `seek`, which clears it. */
  public signal: TurnSignal = 0;
  /** The way there was driven in its head already and touches no lamp post (`PoliceWays`): the driver's eyes need not steer round those. */
  public postsClear = false;
  /** That way is free of walls too: the eyes only see what is nearer than this, s, in case it does not go as planned; set after `seek`, which clears it. */
  public eyesSec = Infinity;
  /** What it does about the player's car on its way (`WayChooser`); set after `seek`, which clears it. */
  public contact: Contact = 'ignore';
  /** Handbrake on once it is nearly at a stop, so that it does not roll on; set after `seek`, which clears it. */
  public hold = false;
  /** While it reverses: tail to the target, to back out of a narrow place, not its nose; set after `seek`, which clears it. */
  public tailFirst = false;

  public seek(x: number, z: number, speed: number, turnRate: number, cornerAccel = 6.5): void {
    this.hasTarget = true;
    this.targetX = x;
    this.targetZ = z;
    this.targetSpeed = speed;
    this.turnRate = turnRate;
    this.cornerAccel = cornerAccel;
    this.hasNext = false;
    this.onLine = false;
    this.signal = 0;
    this.hold = false;
    this.tailFirst = false;
    this.postsClear = false;
    this.eyesSec = Infinity;
    this.contact = 'ignore';
    this.steeringMode = 'physics';
    this.throttleScale = 1;
    this.engineBoost = 1;
    this.gripBoost = 1;
  }

  /** Instead of `seek`: along a racing line, by way of (x, z). */
  public follow(x: number, z: number, speed: number, turnRate: number, cornerAccel: number): void {
    this.seek(x, z, speed, turnRate, cornerAccel);
    this.onLine = true;
  }

  /** Configures Phase 6 steering assist and subtle/out-of-sight pacing multipliers for this step. */
  public setRaceModifiers(
    steeringMode: AiSteeringMode,
    throttleScale = 1,
    engineBoost = 1,
    gripBoost = 1,
  ): void {
    this.steeringMode = steeringMode;
    this.throttleScale = throttleScale;
    this.engineBoost = engineBoost;
    this.gripBoost = gripBoost;
  }

  /** After `seek`, which clears it. */
  public setHelp({ engine, grip }: Readonly<Pick<Help, 'engine' | 'grip'>>): void {
    this.engineBoost = engine;
    this.gripBoost = grip;
  }

  /** After `seek`: the road goes on to (x, z) past the target. */
  public then(x: number, z: number): void {
    this.hasNext = true;
    this.nextX = x;
    this.nextZ = z;
  }

  public stop(): void {
    this.hasTarget = false;
    this.targetSpeed = 0;
    this.signal = 0;
    this.hold = false;
    this.tailFirst = false;
    this.postsClear = false;
    this.eyesSec = Infinity;
    this.contact = 'ignore';
    this.steeringMode = 'physics';
    this.throttleScale = 1;
    this.engineBoost = 1;
    this.gripBoost = 1;
  }
}

/** Follows the city road graph node to node. */
export class RouteFollowerComponent extends Component {
  public static override readonly typeName = 'RouteFollowerComponent';
  constructor(
    public currentNodeId: number,
    public targetNodeId: number,
    public laneOffset = 4.2,
  ) {
    super();
  }

  /** The junction after the target, picked ahead so the car can slow for that turn; -1 until picked. */
  public nextNodeId = -1;
  /** The junction before the current one, so the turn just begun is finished smoothly; -1 when there is none. */
  public prevNodeId = -1;
  /** The lane it keeps to on one-way roads (0: the driver's own), and whether it is still getting over to it. */
  public side: LaneSide = 0;
  public changesLane = false;
  /** The turn meant at a junction further on, where the road before it is too short to change lanes on; -1 for none. */
  public thenAtId = -1;
  public thenNodeId = -1;

  /** Means to go on to `to` (-1: picked later) after the junction ahead, and forgets what was to come after that. */
  public goOnTo(to: number): void {
    this.nextNodeId = to;
    this.thenAtId = -1;
    this.thenNodeId = -1;
  }

  /** Goes on past the junction ahead to `next`, with the turn meant there if there is one. */
  public advance(next: number): void {
    this.prevNodeId = this.currentNodeId;
    this.currentNodeId = this.targetNodeId;
    this.targetNodeId = next;
    if (this.thenAtId === next) this.goOnTo(this.thenNodeId);
    else this.nextNodeId = -1;
  }
}

/** Civilian traffic decision state. */
export class TrafficBrainComponent extends Component {
  public static override readonly typeName = 'TrafficBrainComponent';
  /** How fed up the driver is (honkRules.ts). */
  public readonly honk: HonkState = createHonkState();
  /** Seconds since the driver last thought (`thinksNow`). */
  public sinceThoughtSec = 0;
  /** Just put here: the driver has to look round at once. */
  public thinksAtOnce = true;
  /** Driving out of town past the end of this road (the junction it ends at), or -1: the edge of the map does not hold it. */
  public leavesBy = -1;
  /** Seconds held up by something that is not moving. */
  public stuckSec = 0;
  /** How long the player's standing car has held it up at a light, s: all of the green, and only the first seconds of the red. */
  public heldSec = 0;
  /** Seconds off its road, counted back down while on it. */
  public lostSec = 0;
  /** Seconds left of pulling out into the next lane to get around it. */
  public swerveTimer = 0;
  /** Where it drives meanwhile, m right of the middle of the road. */
  public swerveToM = 0;
  /** Swung out for the player's standing car from afar: back in its lane as soon as it is past. */
  public passesAhead = false;
  /** The player's standing car is right in the way it steers: it stops. */
  public noseShut = false;
  /** Seconds left of pulling onto the shoulder/curb apron to give way to the player. */
  public yieldTimer = 0;
  /** Cooldown after yielding before reacting again so cars rejoin lane flow smoothly. */
  public yieldCooldown = 0;
  /** How far right of `route.laneOffset` it means to be (m); below 0 is left. */
  public yieldOffset = 0;
  /** Seconds it still only signals before it moves over. */
  public yieldWait = 0;
  /** Getting out of the way of a car coming head on (see headOnThreat). */
  public dodging = false;
  /** Seconds spent stopped at a green light / box mouth (triggers anti-gridlock drain). */
  public gridlockSec = 0;
  /** Temporary bypass of downstream box-clearance hold so jammed junctions always clear. */
  public gridlockClearTimer = 0;
  /** Turn-signal / hazard blinker state (-1 left, 0 off, 1 right, 2 hazards). */
  public signalDir: TurnSignal = 0;
  /** Seconds remaining before a collision-promoted rigid-body rig may be returned to pool. */
  public physicsCooldownSec = 0;
  /** Whether the car is inside the inner active simulation bubble. */
  public inInnerRing = false;
  /** Shader RGBA paint variation applied on top of a pooled traffic mesh. */
  public paintTint: [number, number, number, number] = [1, 1, 1, 1];
  /** Where it is going: a place of `TownTrips`, or -1 for nowhere in particular. */
  public trip = -1;
  /** How many places it has been given, for picking another. */
  public tripCount = 0;
  /** It was given its place far from the player. */
  public tripAway = false;
  /** Seconds until it notices that its light has turned green. */
  public greenSec = 0;
  /** Randomized license plate identifier assigned at spawn/recycle. */
  public plateCode = '1MRJ-990';
  constructor(
    public readonly archetypeId: VehicleArchetypeId,
    public cruiseSpeed: number,
    /** How this type of vehicle drives. */
    public readonly profile: TrafficProfile = DEFAULT_TRAFFIC_PROFILE,
    /** How the driver feels; `profile` and `cruiseSpeed` have it in them already. */
    public readonly mood: DriverMood = USUAL_MOOD,
  ) {
    super();
  }

  /** Put somewhere else, with nothing behind them and nowhere to go yet. */
  public startOver(): void {
    this.leavesBy = -1;
    this.sinceThoughtSec = 0;
    this.thinksAtOnce = true;
    this.stuckSec = 0;
    this.heldSec = 0;
    this.lostSec = 0;
    this.trip = -1;
    this.greenSec = 0;
    this.swerveTimer = 0;
    this.yieldTimer = 0;
    this.yieldCooldown = 0;
    this.yieldOffset = 0;
    this.yieldWait = 0;
    this.dodging = false;
    this.gridlockSec = 0;
    this.gridlockClearTimer = 0;
    this.signalDir = 0;
    this.physicsCooldownSec = 0;
  }
}

/** A car that stands at the curb. When one drives off, it is traffic like any other until nobody sees it; then it parks again. */
export class ParkedCarComponent extends Component {
  public static override readonly typeName = 'ParkedCarComponent';
  /** It stands at its place, with nobody at the wheel. */
  public parked = true;
  /** Its place. */
  public x = 0;
  public z = 0;
  /** And how full the curbs have to be for that to be taken (`CurbSpot.rank`). */
  public rank = 0;
  /** Seconds until it pulls out, signaling; -1 when it stays. */
  public leavingSec = -1;
  /** It was hit and stands where that left it. */
  public knocked = false;
  /** Its lights still flash for so long, s. */
  public alarmSec = 0;

  /** Nobody is at the wheel, nor about to drive off. */
  public get empty(): boolean {
    return this.parked && this.leavingSec < 0;
  }
}

/** Free-roam AI rival / Drivatar patrolling open streets with LOD physics promotion. */
export class RoamerBrainComponent extends Component implements RouteDriver, StandoffDriver {
  public static override readonly typeName = 'RoamerBrainComponent';
  public destNodeId = -1;
  public route: RoutePoint[] = [];
  public routeIndex = 0;
  /** See `RouteDriver`. */
  public offWaySec = 0;
  public wedgeX = 0;
  public wedgeZ = 0;
  public wedges = 0;
  public backing = false;
  /** See `StandoffDriver`. */
  public heldUpSec = 0;
  public waitSec = 0;
  public metId = -2;
  public meetings = 0;
  public physicsPromoted = false;
  /** How far to the right of its way it is passing a car, m. */
  public passM = 0;
  public challenged = false;
  /** In a race with other street racers (`StreetRaces`): closing up, easing off for the others, or racing. */
  public race: 'gather' | 'wait' | 'race' | null = null;
  public assetReady = true;
  public assetWarmProgress = 1;
  public currentLateralOffsetM = 0;
  /** What it found when it last looked at the ways open to it (`LineWayMemory`). */
  public wayInSteps = -1;
  public waySideM = 0;
  public wayHoldSec = 0;
  public wayAside = false;
  public wayLimitMs = Infinity;
  public wayClear = true;
  public overtaking = false;
  public drafting = false;
  /** Where it last got anywhere, and how long ago (s): one that is wedged is put back on the road out of sight. */
  public stuckX = 0;
  public stuckZ = 0;
  public stuckSec = 0;
  /** How long it has been held in front of the player's standing car, s. */
  public heldByPlayerSec = 0;
  constructor(
    public readonly roamerId: string,
    public readonly name: string,
    public readonly specId: VehicleArchetypeId,
    public readonly personality: RacerCharacter['street'],
    public readonly baseSpeedMs: number,
  ) {
    super();
  }
}

/** Police patrol / pursuit decision state. */
export class PoliceBrainComponent extends Component {
  public static override readonly typeName = 'PoliceBrainComponent';
  /** What it is told to do. Written by `PoliceControlRoom` alone (and by a rewind). */
  public order: PoliceOrder = FIRST_ORDER;
  /** Seconds until this cop gives up; full again whenever one of them sees the player. */
  public heatTimer = 0;
  /** Waiting beside a player who stands still. */
  public holding = false;
  /** After ramming the player, seconds left backing off before the next lunge. */
  public ramCooldown = 0;
  /** Road waypoints toward the player while a building blocks the direct line (see planRoadRoute). */
  public route: RoutePoint[] = [];
  public routeIndex = 0;
  /** The way it was last driving on the chase, from where it was to where it was headed; 0, 0 before that. */
  public goingX = 0;
  public goingZ = 0;
  /** Where that is, and for how long already its way has led back. */
  public goingToX = 0;
  public goingToZ = 0;
  public turnSec = 0;
  /** The bend it is coming to (a junction), and how many times too fast it takes that one. */
  public bendNode = -1;
  public bendFactor = 1;
  /** Whether it looks out for other cars at all just now, and for how long, s. */
  public missesCars = false;
  public carsMissedSec = 0;
  /** The way it chose last (`PoliceWays`): how far beside the one to its goal, m to the right, and how far on it aims, how fast at most, whether it is free, how long it keeps to it, s, and in how many steps it looks again (-1: has not yet). */
  public waySideM = 0;
  public wayAimM = 0;
  public wayLimitMs = Infinity;
  public wayClear = false;
  public wayHoldSec = 0;
  public wayInSteps = -1;
  /** Where it was going when it last looked. */
  public wayGoalX = 0;
  public wayGoalZ = 0;
  /** Seconds until the chase route is planned again. */
  public replanSec = 0;
  /** Seconds until the line of sight to the player is checked again. */
  public sightCheckSec = 0;
  /** Whether nothing stood between this cop and the player at the last check. */
  public playerInSight = true;
  /** Its part in the chase, from the control room. */
  public role: 'patrol' | 'primary' | 'flanker' | 'blocker' | 'interceptor' = 'patrol';
  /** The junction where it is to cut the player off, -1 for none, where that is, how long it has stood there and for how long the player has not been on the way to it any more, s (InterceptDesk). */
  public cutNode = -1;
  public cutX = 0;
  public cutY = 0;
  public cutZ = 0;
  public cutSec = 0;
  public cutLostSec = 0;
  /** Where it stood when it last got somewhere and for how long it has not since, s, and for how long more it is given no part in the chase as it was stuck (HandOverDesk). */
  public stuckX = 0;
  public stuckZ = 0;
  public stuckSec = 0;
  public outSec = 0;
  /** Whether it sees the player, near enough and with no wall between (`playerInSight` is whether it could drive straight at them). */
  public seesPlayer = false;
  /** Where it is looking: first where the player was last seen, then places further and further round it. */
  public lastKnownX = 0;
  public lastKnownY = 0;
  public lastKnownZ = 0;
  /** Seconds until it looks for them again, and spent on the way to this place. */
  public lookSec = 0;
  public searchLegSec = 0;
  /** How many such places it has been sent to since the player was last seen. */
  public searchLeg = 0;
  /** On its way to the far side of the first place, to come to it from there; and whether that was decided already. */
  public searchRound = false;
  public searchSided = false;
  /** The way into a dead end it looks into, from the street on, and where on it the cop is; back out once past the end. */
  public lookIn: { x: number; z: number }[] = [];
  public lookInStep = 0;
  /** After giving up, seconds left driving on to the last place. */
  public searchTimer = 0;
  /** Which side of the player it boxes in or nudges from: -1 left, 1 right. */
  public side: -1 | 1 = 1;
  /** Whether nothing stands between it and its place in the team, and seconds until it looks again. */
  public placeClear = true;
  public placeCheckSec = 0;
  /** Nothing solid or wet stands on the straight line to the player, and the seconds until that is looked at again. */
  public straightClear = true;
  public straightCheckSec = 0;
  /** What it does about a player who comes toward it (FrontDesk), and for how long already. */
  public front: FrontMove = 'none';
  public frontSec = 0;
  /** Whether the way to them was clear when it last looked, and seconds until it looks again. */
  public frontClear = false;
  public frontCheckSec = 0;
  /** Swinging across the street: slow enough to turn; and there. */
  public frontTurning = false;
  public frontStands = false;
  /** Seconds it has been far behind the chase. */
  public behindSec = 0;
  /** Out of action until it is repaired out of sight (PoliceRecoverySystem), and for how long already. */
  public wrecked = false;
  public wreckedSec = 0;
  /** At the curb, or on the way to that place: (standbyX, standbyZ); PoliceStandbySystem's own, which gives the place up once it has another job. */
  public standby = false;
  public standbyX = 0;
  public standbyZ = 0;
  /** Seconds until it drives on, or while it drives until it next pulls over; under 0 until that is first decided. */
  public standbySec = -1;
  /** On patrol: how long the player's standing car has held it up, s; the junction it drives to while it goes round that car, -1 when it does not; and how far right of the road's middle, m. */
  public heldSec = 0;
  public passOn = -1;
  public passToM = 0;
  /** Its part round a player who stands in a gap or a yard (GapEntry): driving in or waiting at an end of it; by which way, how many wait there before it, and the next corner. */
  public gapPart: 'none' | 'enter' | 'wait' = 'none';
  public gapWay = 0;
  public gapPlace = 0;
  /** One who waits and was pushed into the mouth, or stands behind such a one, backs off to its place, and stands there. */
  public gapBacks = false;
  public gapStep = 0;
  /** Off the road, how long it has got nowhere, s (YardExit). */
  public jamSec = 0;
  /** On patrol: its patience at a junction that does not clear (`wearOutPatience`). */
  public gridlockSec = 0;
  public gridlockClearTimer = 0;
  /** Off its patrol route: it goes to the nearest junction before patrolling again. */
  public offRoute = false;

  constructor(
    /** Which special car this is (its vehicle id), brought out by PoliceReserveSystem; empty for the usual ones. */
    public readonly reserve = '',
    /** Its number, by which the control room knows it; 0 for one that has none. */
    public readonly unit = 0,
  ) {
    super();
  }

  /** On the chase, or back on it once its roadblock is lifted. */
  public get chasing(): boolean {
    return this.order.job === 'chase' || this.order.then === 'chase';
  }

  /** Parked broadside across a street as part of a roadblock. */
  public get roadblock(): boolean {
    return this.order.job === 'block';
  }

  /** Looking for a player who hides (PoliceHuntSystem). */
  public get hunting(): boolean {
    return this.order.job === 'search';
  }
}

/** Where the police helicopter is in its work: not here, on its way, over the player, looking for them, on its way home. */
export type HelicopterPhase = 'away' | 'coming' | 'over' | 'searching' | 'leaving';

/** The police helicopter (PoliceHelicopterSystem): it touches nothing, so it has no body. */
export class HelicopterComponent extends Component {
  public static override readonly typeName = 'HelicopterComponent';
  public phase: HelicopterPhase = 'away';
  public x = 0;
  public y = 0;
  public z = 0;
  public vx = 0;
  public vz = 0;
  public headingRad = 0;
  /** Its way to go: ahead of the player, back over the street they took, to a place on that street first, or over the roofs. */
  public way: 'front' | 'behind' | 'via' | 'high' = 'high';
  /** That place; for `front` the direction it keeps ahead in. */
  public viaX = 0;
  public viaY = 0;
  public viaZ = 0;
  /** Where its light points. */
  public aimX = 0;
  public aimY = 0;
  public aimZ = 0;
  /** Whether it sees the player, for how long it has not, and seconds until it looks again. */
  public sees = false;
  public unseenSec = 0;
  public lookSec = 0;
  /** How long it has been here, how long it has been searching, and seconds until it may come again. */
  public overSec = 0;
  public searchSec = 0;
  public restSec = 0;
  /** Where the player was a step ago. */
  public playerX = 0;
  public playerZ = 0;
  /** Its own clock, and the way the player took by it. */
  public clockSec = 0;
  public readonly trail: { x: number; y: number; z: number; t: number }[] = [];
}

/**
 * The car the player tails in a `tail` mission: parked at the mission's start
 * until it runs, then driving its stops in order (TailTargetSystem).
 */
export class TailTargetComponent extends Component {
  public static override readonly typeName = 'TailTargetComponent';
  /** The stop it drives to next; equal to the stop count once it has arrived. */
  public stopIndex = 0;
  public arrived = false;
  /** Seconds left waiting at the stop it just reached. */
  public waitSec = 0;
  /** Road waypoints toward the next stop (see planRoadRoute). */
  public route: Array<{ x: number; z: number }> = [];
  public routeIndex = 0;
  /** Which stop `route` was planned for; -1 forces a replan. */
  public routeKey = -1;
  constructor(
    /** The mission, or step of one, this car belongs to (`runKey`). */
    public readonly runKey: string,
  ) {
    super();
  }

  public reset(): void {
    this.stopIndex = 0;
    this.arrived = false;
    this.waitSec = 0;
    this.route = [];
    this.routeIndex = 0;
    this.routeKey = -1;
  }
}

/** Rival racer progress through the current mission. */
export class RivalBrainComponent extends Component implements GateProgress, RouteDriver, StandoffDriver {
  public static override readonly typeName = 'RivalBrainComponent';
  public checkpointIndex = 0;
  public taken = 0;
  public lap = 1;
  public finished = false;
  public lastGateTime = 0;
  public blocked = false;
  public mustLeave = false;
  public wrongWay = false;
  public backM = 0;
  /** Where it was last step, to see which gates it drove through; null after being put somewhere. */
  public lastAt: { x: number; z: number } | null = null;
  /** Road waypoints toward the next checkpoint (see planRoadRoute). */
  public route: RoutePoint[] = [];
  public routeIndex = 0;
  /** See `RouteDriver`. */
  public offWaySec = 0;
  public wedgeX = 0;
  public wedgeZ = 0;
  public wedges = 0;
  public backing = false;
  /** Driving to its checkpoint by road, as it got no further on the line; since it was at (detourX, detourZ). */
  public detour = false;
  public detourX = 0;
  public detourZ = 0;
  /** For how long, s, and where it last got on. */
  public detourSec = 0;
  public movedX = 0;
  public movedZ = 0;
  /** Which lap/checkpoint `route` was planned for; -1 forces a replan. */
  public routeKey = -1;
  /** Assigned normalized multi-line corridor fraction (-0.36..+0.36) so packs race side-by-side cleanly. */
  public laneSlotFraction = 0;
  /** Smoothly blended lateral corridor offset (m) from track centerline. */
  public currentLateralOffsetM = 0;
  /** What it found when it last looked at the ways open to it (`LineWayMemory`). */
  public wayInSteps = -1;
  public waySideM = 0;
  public wayHoldSec = 0;
  public wayAside = false;
  public wayLimitMs = Infinity;
  public wayClear = true;
  /** Cached sample hint index on the active TrackRibbon. */
  public ribbonSampleHint = -1;
  /** Once finished: how far along the race line it pulls up. */
  public parkAtM: number | null = null;
  /** Active overtake / drafting / defensive-line telemetry flags. */
  public overtaking = false;
  public drafting = false;
  public defending = false;
  public visibleToPlayer = false;
  public hiddenBoostActive = false;
  /** Getting a bend wrong: for how much longer, s, and where they last made up their mind about one, m along the line (BendSlips). */
  public slipSec = 0;
  public bendAtM = -Infinity;
  /** And how fast that one can be taken, and how slow they got in it, m/s. */
  public bendMs = 0;
  public slowestMs = 0;
  /** Going round a car that stands in the way: how far to the right. */
  public passM = 0;
  /** See `StandoffDriver`. */
  public heldUpSec = 0;
  public waitSec = 0;
  public metId = -2;
  public meetings = 0;
  /** Held in front of the player's standing car for this long, s (`PlayerCarGuard`). */
  public heldByPlayerSec = 0;
  /** And right by it for this long, s, without getting away. */
  public byPlayerSec = 0;
  /** How far along the course it was when it last got further, m, and how long ago that is (RivalRecovery). */
  public gainedM = -Infinity;
  public noGainSec = 0;
  constructor(
    public readonly name: string,
    public baseSpeed: number,
    /** Races only in class races of this class; null for the open races. */
    public readonly carClass: CarClass | null = null,
    /** What kind of driver this is. */
    public readonly character: RacerCharacter = racerCharacter(),
    /** Their turn to race, where the player says how many do. */
    public readonly rank: RivalRank = { own: 0, open: 0 },
  ) {
    super();
  }

  /** Whether this rival races in a mission open to `carClass` (undefined: an open race), against so many `opponents` if the player chose how many. */
  public racesIn(carClass: CarClass | undefined, opponents?: number): boolean {
    if (opponents !== undefined && !carClass) return this.rank.open < opponents;
    return this.carClass === (carClass ?? null) && this.rank.own < (opponents ?? Infinity);
  }

  /** Drop the current route so the next update plans a fresh one. */
  public clearRoute(): void {
    this.lastAt = null;
    this.route = [];
    this.routeIndex = 0;
    this.routeKey = -1;
    this.ribbonSampleHint = -1;
    this.detour = this.backing = false;
    this.wedges = this.offWaySec = 0;
    this.parkAtM = null;
    this.passM = this.heldUpSec = this.waitSec = this.meetings = 0;
    this.metId = -2;
    this.gainedM = -Infinity;
    this.noGainSec = 0;
    this.slipSec = 0;
    this.bendAtM = -Infinity;
    this.overtaking = false;
    this.drafting = false;
  }
}

/** Pedestrian walk + ESRB "E" evasive dive state. */
export class PedestrianBrainComponent extends Component {
  public static override readonly typeName = 'PedestrianBrainComponent';
  public readonly position: Vec3 = vec3.create();
  /** Position and heading at the start of the last fixed step (for render interpolation). */
  public readonly prevPosition: Vec3 = vec3.create();
  public prevHeadingRad = 0;
  /** Somebody or something stood in their way when they last looked. */
  public hemmedIn = false;
  /** What is left of the way they last chose, m a step, and for how many steps: then they think again. */
  public glideX = 0;
  public glideZ = 0;
  public glideSteps = 0;
  public readonly homeA: Vec3 = vec3.create();
  public readonly homeB: Vec3 = vec3.create();
  public headingRad = 0;
  public walkT = 0;
  public walkDir = 1;
  public walkSpeed = 1.6;
  public readonly baseWalkSpeed: number;
  public routeSegKey = -1;
  /** A wall pushed them back at the last check, so they are checked every step. */
  public touchingWall = false;
  public diveTimer = 0;
  public diveDuration = PEOPLE_TUNING.dive.sec;
  public readonly diveVel: Vec3 = vec3.create();
  public hopTimer = 0;
  public hopDuration = PEOPLE_TUNING.startle.sec;
  public hopCooldown = 0;
  /**
   * Set for a pedestrian whose walk is a crosswalk (homeA/homeB are its curbs):
   * they wait at each curb until the crossed traffic has a long enough red.
   */
  public crossing: { node: CityRoadNode; span: CrosswalkSpan } | null = null;
  /** Seconds left standing still before the next few steps (crowds). */
  public pauseSec = 0;
  /** Longest stand at each end of the walk; 0 = never stops (walkers, crossers). */
  public pauseMaxSec = 0;
  /** Seeds the length of each stand, so the crowd doesn't move in step. */
  public pauseSeed = 1;
  /** The point a standing pedestrian turns to face (a crowd's middle). */
  public facing: { x: number; z: number } | null = null;
  /** Queued connected sidewalk/crosswalk legs from A* errand planning. */
  public errandQueue: Array<{
    segKey: number;
    ax: number;
    az: number;
    bx: number;
    bz: number;
    crossing: { node: CityRoadNode; span: CrosswalkSpan } | null;
  }> = [];
  /** How afraid they are, 0..1, and where what scared them was. */
  public fear = 0;
  public readonly scare = { x: 0, z: 0 };
  /** They already turned back for the fright they are in. */
  public turnedBack = false;
  /** Someone in their group fell behind this step. */
  public waits = false;
  /** What a shout of theirs sounds like; null keeps them quiet. */
  public voice: { sound: string; pitch: number } | null = null;
  public shoutRestSec = 0;

  constructor(homeA: Vec3, homeB: Vec3, walkSpeed: number) {
    super();
    vec3.copy(this.homeA, homeA);
    vec3.copy(this.homeB, homeB);
    vec3.copy(this.position, homeA);
    vec3.copy(this.prevPosition, homeA);
    this.walkSpeed = walkSpeed;
    this.baseWalkSpeed = walkSpeed;
  }
}

/** A pedestrian who walks with another, at their side or behind them, instead of going their own way. */
export class PedestrianCompanionComponent extends Component {
  public static override readonly typeName = 'PedestrianCompanionComponent';
  constructor(
    public readonly leader: EntityId,
    /** 1 for the first who follows, 2 for the next. */
    public readonly order: number,
    public readonly sideM: number,
    public readonly backM: number,
  ) {
    super();
  }
}
