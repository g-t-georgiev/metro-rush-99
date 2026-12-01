import { Component, TransportKind } from '@metro/shared';
import { DriveInputs } from '../engine/input';
import { mat4, quat, Quat, vec3, Vec3 } from '../engine/math';
import { AgentPhysicsBody, RaycastVehicle } from '../engine/physics';
import { RenderItem } from '../engine/renderer';
import { TransformNode } from '../engine/scene';
import { ChaseCameraController } from '../game/chaseCamera';
import { CityWorld } from '../game/cityBuilder';
import { MissionManager } from '../game/missions';
import { VehicleArchetypeId } from '../game/vehicles';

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

export class PlayerVehicleComponent extends Component {
  public static override readonly typeName = 'PlayerVehicleComponent';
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
  public readonly targetPosition: Vec3 = vec3.create(0, 0.85, 24);
  public readonly targetRotation: Quat = quat.identity();
  public readonly velocity: Vec3 = vec3.create();
  public speedKmh = 0;
  public isDrifting = false;
  public transport: TransportKind = 'websocket';
  public readonly bodyNode: TransformNode;
  public readonly wheelNodes: [TransformNode, TransformNode, TransformNode, TransformNode];
  public readonly renderItems: RenderItem[];
  public wheelSpinAngle = 0;

  constructor(
    peerId: string,
    name: string,
    color: [number, number, number],
    bodyNode: TransformNode,
    wheelNodes: [TransformNode, TransformNode, TransformNode, TransformNode],
    renderItems: RenderItem[],
  ) {
    super();
    this.peerId = peerId;
    this.name = name;
    this.color = color;
    this.bodyNode = bodyNode;
    this.wheelNodes = wheelNodes;
    this.renderItems = renderItems;
  }
}

export class TrafficAgentComponent extends Component {
  public static override readonly typeName = 'TrafficAgentComponent';
  public readonly archetypeId: VehicleArchetypeId;
  public readonly physics: AgentPhysicsBody;
  public readonly renderItem: RenderItem;
  public readonly shadowItem: RenderItem;
  public currentNodeId: number;
  public targetNodeId: number;
  public cruiseSpeed: number;
  public laneOffset = 4.2;
  public active = true;

  constructor(
    archetypeId: VehicleArchetypeId,
    physics: AgentPhysicsBody,
    renderItem: RenderItem,
    shadowItem: RenderItem,
    currentNodeId: number,
    targetNodeId: number,
    cruiseSpeed: number,
  ) {
    super();
    this.archetypeId = archetypeId;
    this.physics = physics;
    this.renderItem = renderItem;
    this.shadowItem = shadowItem;
    this.currentNodeId = currentNodeId;
    this.targetNodeId = targetNodeId;
    this.cruiseSpeed = cruiseSpeed;
  }
}

export class PoliceAgentComponent extends Component {
  public static override readonly typeName = 'PoliceAgentComponent';
  public readonly physics: AgentPhysicsBody;
  public readonly renderItem: RenderItem;
  public readonly shadowItem: RenderItem;
  public currentNodeId: number;
  public targetNodeId: number;
  public chasing = false;
  public heatTimer = 0;
  public active = true;

  constructor(
    physics: AgentPhysicsBody,
    renderItem: RenderItem,
    shadowItem: RenderItem,
    currentNodeId: number,
    targetNodeId: number,
  ) {
    super();
    this.physics = physics;
    this.renderItem = renderItem;
    this.shadowItem = shadowItem;
    this.currentNodeId = currentNodeId;
    this.targetNodeId = targetNodeId;
  }
}

export class RivalAgentComponent extends Component {
  public static override readonly typeName = 'RivalAgentComponent';
  public readonly name: string;
  public readonly physics: AgentPhysicsBody;
  public readonly renderItem: RenderItem;
  public readonly shadowItem: RenderItem;
  public checkpointIndex = 0;
  public lap = 1;
  public finished = false;
  public baseSpeed: number;
  public active = false;

  constructor(
    name: string,
    physics: AgentPhysicsBody,
    renderItem: RenderItem,
    shadowItem: RenderItem,
    baseSpeed: number,
  ) {
    super();
    this.name = name;
    this.physics = physics;
    this.renderItem = renderItem;
    this.shadowItem = shadowItem;
    this.baseSpeed = baseSpeed;
  }
}

export class PedestrianAgentComponent extends Component {
  public static override readonly typeName = 'PedestrianAgentComponent';
  public readonly position: Vec3 = vec3.create();
  public readonly homeA: Vec3 = vec3.create();
  public readonly homeB: Vec3 = vec3.create();
  public headingRad = 0;
  public walkT = 0;
  public walkDir = 1;
  public walkSpeed = 1.6;
  public diveTimer = 0;
  public diveDuration = 0.68;
  public readonly diveVel: Vec3 = vec3.create();
  public readonly renderItem: RenderItem;

  constructor(renderItem: RenderItem, homeA: Vec3, homeB: Vec3, walkSpeed: number) {
    super();
    this.renderItem = renderItem;
    vec3.copy(this.homeA, homeA);
    vec3.copy(this.homeB, homeB);
    vec3.copy(this.position, homeA);
    this.walkSpeed = walkSpeed;
    this.renderItem.worldMatrix = mat4.create();
  }
}

export class CityComponent extends Component {
  public static override readonly typeName = 'CityComponent';
  public readonly city: CityWorld;

  constructor(city: CityWorld) {
    super();
    this.city = city;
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

export class MissionBeaconComponent extends Component {
  public static override readonly typeName = 'MissionBeaconComponent';
  public readonly manager: MissionManager;
  public readonly beaconItem: RenderItem;
  public readonly beaconNode: TransformNode = new TransformNode();
  public visible = false;

  constructor(manager: MissionManager, beaconItem: RenderItem) {
    super();
    this.manager = manager;
    this.beaconItem = beaconItem;
  }
}
