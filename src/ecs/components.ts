import { Component, TransportKind } from '@metro/shared';
import type { DriveInputs } from '../engine/input';
import { quat, Quat, vec3, Vec3 } from '../engine/math';
import { AgentPhysicsBody, RaycastVehicle } from '../engine/physics';
import type { RenderItem } from '../engine/renderer';
import { TransformNode } from '../engine/scene';
import type { ChaseCameraController } from '../game/chaseCamera';
import type { CityRoadNode } from '../game/cityBake';
import type { CrosswalkSpan } from '../game/crosswalks';
import { createHonkState, HonkState } from '../game/honkRules';
import { VehicleArchetypeId } from '../game/vehicles';
import { PlaybackClock, SnapshotBuffer } from '../engine/snapshotBuffer';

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

/** How the player's car is drawn: scene nodes and mesh items, posed by the render system. */
export class PlayerVisualComponent extends Component {
  public static override readonly typeName = 'PlayerVisualComponent';
  public readonly vehicle: RaycastVehicle;
  public readonly bodyNode: TransformNode;
  public readonly wheelNodes: [TransformNode, TransformNode, TransformNode, TransformNode];
  public readonly shadowNode: TransformNode = new TransformNode();
  public readonly arrowNode: TransformNode = new TransformNode();
  public readonly cockpitNode: TransformNode = new TransformNode();
  public bodyRenderItem: RenderItem;
  public wheelRenderItems: [RenderItem, RenderItem, RenderItem, RenderItem];
  public shadowRenderItem: RenderItem;
  public arrowRenderItem: RenderItem;
  public cockpitRenderItem: RenderItem;
  public arrowVisible = false;

  constructor(
    vehicle: RaycastVehicle,
    bodyNode: TransformNode,
    wheelNodes: [TransformNode, TransformNode, TransformNode, TransformNode],
    bodyRenderItem: RenderItem,
    wheelRenderItems: [RenderItem, RenderItem, RenderItem, RenderItem],
    shadowRenderItem: RenderItem,
    arrowRenderItem: RenderItem,
    cockpitRenderItem: RenderItem,
  ) {
    super();
    this.vehicle = vehicle;
    this.bodyNode = bodyNode;
    this.wheelNodes = wheelNodes;
    this.bodyRenderItem = bodyRenderItem;
    this.wheelRenderItems = wheelRenderItems;
    this.shadowRenderItem = shadowRenderItem;
    this.arrowRenderItem = arrowRenderItem;
    this.cockpitRenderItem = cockpitRenderItem;
  }
}

export class RemoteVehicleComponent extends Component {
  public static override readonly typeName = 'RemoteVehicleComponent';
  public readonly peerId: string;
  public readonly name: string;
  public readonly color: [number, number, number];
  /** States received, drawn a little in the past between two of them. */
  public readonly buffer = new SnapshotBuffer();
  /** The sender's clock as seen from here, and how far behind it to draw. */
  public readonly clock = new PlaybackClock();
  public speedKmh = 0;
  public isDrifting = false;
  /** The car the peer says it drives; picks its engine sound. */
  public vehicleId: string | null = null;
  public transport: TransportKind = 'websocket';
  public readonly bodyNode: TransformNode;
  public readonly wheelNodes: [TransformNode, TransformNode, TransformNode, TransformNode];
  public readonly renderItems: RenderItem[];
  public wheelSpinAngle = 0;
  /**
   * A time trial's ghost rather than another player: driven from a
   * recorded track on the mission clock (`GhostPlaybackSystem`), not by
   * the network.
   */
  public readonly ghost: boolean;

  constructor(
    peerId: string,
    name: string,
    color: [number, number, number],
    bodyNode: TransformNode,
    wheelNodes: [TransformNode, TransformNode, TransformNode, TransformNode],
    renderItems: RenderItem[],
    ghost = false,
  ) {
    super();
    this.ghost = ghost;
    this.peerId = peerId;
    this.name = name;
    this.color = color;
    this.bodyNode = bodyNode;
    this.wheelNodes = wheelNodes;
    this.renderItems = renderItems;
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
  /**
   * The body's pose as its car left it at the end of the last step. A body
   * moved further than collisions could, or turned, was put somewhere on
   * purpose (respawn, roadblock, race grid) and its car goes there too.
   */
  public syncedX: number;
  public syncedZ: number;
  public syncedHeadingRad: number;
  /**
   * The car under this body: driven with the player's own physics. Without
   * one (tests, bare bodies) the body moves kinematically.
   */
  constructor(
    public readonly body: AgentPhysicsBody,
    public readonly vehicle: RaycastVehicle | null = null,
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

/** Mesh draw items owned by an entity. The render system draws every one while the entity is active. */
export class RenderableComponent extends Component {
  public static override readonly typeName = 'RenderableComponent';
  constructor(public readonly items: RenderItem[]) {
    super();
  }
}

/** Planar blob shadow under a kinematic body. */
export class ShadowCasterComponent extends Component {
  public static override readonly typeName = 'ShadowCasterComponent';
  constructor(
    public readonly item: RenderItem,
    public readonly scaleX: number,
    public readonly scaleZ: number,
  ) {
    super();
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
  /** Sideways grip a car's driver uses in corners, m/s² (see aiDriver.ts). */
  public cornerAccel = 6.5;

  public seek(x: number, z: number, speed: number, turnRate: number, cornerAccel = 6.5): void {
    this.hasTarget = true;
    this.targetX = x;
    this.targetZ = z;
    this.targetSpeed = speed;
    this.turnRate = turnRate;
    this.cornerAccel = cornerAccel;
    this.hasNext = false;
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
}

/** Civilian traffic decision state. */
export class TrafficBrainComponent extends Component {
  public static override readonly typeName = 'TrafficBrainComponent';
  /** How fed up the driver is (honkRules.ts). */
  public readonly honk: HonkState = createHonkState();
  /** Seconds held up by something that is not moving. */
  public stuckSec = 0;
  /** Seconds left of pulling out into the next lane to get around it. */
  public swerveTimer = 0;
  constructor(
    public readonly archetypeId: VehicleArchetypeId,
    public cruiseSpeed: number,
    /** Horn pitch multiplier: buses and trucks honk lower. */
    public readonly hornPitch = 1,
  ) {
    super();
  }
}

/** Police patrol / pursuit decision state. */
export class PoliceBrainComponent extends Component {
  public static override readonly typeName = 'PoliceBrainComponent';
  public chasing = false;
  public heatTimer = 0;
  /** Parked broadside across a street as part of a roadblock. */
  public roadblock = false;
  /** After ramming the player, seconds left backing off before the next lunge. */
  public ramCooldown = 0;
  /** Road waypoints toward the player while a building blocks the direct line (see planRoadRoute). */
  public route: Array<{ x: number; z: number }> = [];
  public routeIndex = 0;
  /** Seconds until the chase route is planned again. */
  public replanSec = 0;
  /** Seconds until the line of sight to the player is checked again. */
  public sightCheckSec = 0;
  /** Whether nothing stood between this cop and the player at the last check. */
  public playerInSight = true;
}

/** Rival racer progress through the current mission. */
export class RivalBrainComponent extends Component {
  public static override readonly typeName = 'RivalBrainComponent';
  public checkpointIndex = 0;
  public lap = 1;
  public finished = false;
  /** Road waypoints toward the next checkpoint (see planRoadRoute). */
  public route: Array<{ x: number; z: number }> = [];
  public routeIndex = 0;
  /** Which lap/checkpoint `route` was planned for; -1 forces a replan. */
  public routeKey = -1;
  constructor(
    public readonly name: string,
    public baseSpeed: number,
  ) {
    super();
  }

  /** Drop the current route so the next update plans a fresh one. */
  public clearRoute(): void {
    this.route = [];
    this.routeIndex = 0;
    this.routeKey = -1;
  }
}

/** Pedestrian walk + ESRB "E" evasive dive state. */
export class PedestrianBrainComponent extends Component {
  public static override readonly typeName = 'PedestrianBrainComponent';
  public readonly position: Vec3 = vec3.create();
  /** Position and heading at the start of the last fixed step (for render interpolation). */
  public readonly prevPosition: Vec3 = vec3.create();
  public prevHeadingRad = 0;
  public readonly homeA: Vec3 = vec3.create();
  public readonly homeB: Vec3 = vec3.create();
  public headingRad = 0;
  public walkT = 0;
  public walkDir = 1;
  public walkSpeed = 1.6;
  public diveTimer = 0;
  public diveDuration = 0.68;
  public readonly diveVel: Vec3 = vec3.create();
  /**
   * Set for a pedestrian whose walk is a crosswalk (homeA/homeB are its curbs):
   * they wait at each curb until the crossed traffic has a long enough red.
   */
  public crossing: { node: CityRoadNode; span: CrosswalkSpan } | null = null;

  constructor(homeA: Vec3, homeB: Vec3, walkSpeed: number) {
    super();
    vec3.copy(this.homeA, homeA);
    vec3.copy(this.homeB, homeB);
    vec3.copy(this.position, homeA);
    vec3.copy(this.prevPosition, homeA);
    this.walkSpeed = walkSpeed;
  }
}

export class CameraRigComponent extends Component {
  public static override readonly typeName = 'CameraRigComponent';
  public readonly controller: ChaseCameraController;

  constructor(controller: ChaseCameraController) {
    super();
    this.controller = controller;
  }
}

/** The floating checkpoint beacon (client only); the render system places it at the mission's next target. */
export class MissionBeaconComponent extends Component {
  public static override readonly typeName = 'MissionBeaconComponent';
  public readonly beaconItem: RenderItem;
  public readonly beaconNode: TransformNode = new TransformNode();
  public visible = false;

  constructor(beaconItem: RenderItem) {
    super();
    this.beaconItem = beaconItem;
  }
}

/**
 * What an AI car sounds like (presentation only: added with its render
 * parts, so a headless sim has none). `src/game/worldSounds.ts` plays it,
 * placed at the car, while the car is near the camera.
 */
export class EngineSoundComponent extends Component {
  public static override readonly typeName = 'EngineSoundComponent';
  constructor(
    /** Sound id (or cue) of the engine. */
    public readonly sound: string,
  ) {
    super();
  }
}
