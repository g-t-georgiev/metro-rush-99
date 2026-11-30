import { Component, TransportKind } from '@metro/shared';
import { DriveInputs } from '../engine/input';
import { quat, Quat, vec3, Vec3 } from '../engine/math';
import { RaycastVehicle } from '../engine/physics';
import { RenderItem } from '../engine/renderer';
import { TransformNode } from '../engine/scene';
import { ChaseCameraController } from '../game/chaseCamera';
import { CityWorld } from '../game/cityBuilder';
import { MissionManager } from '../game/missions';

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
  public readonly bodyRenderItem: RenderItem;
  public readonly wheelRenderItems: [RenderItem, RenderItem, RenderItem, RenderItem];

  constructor(
    vehicle: RaycastVehicle,
    bodyNode: TransformNode,
    wheelNodes: [TransformNode, TransformNode, TransformNode, TransformNode],
    bodyRenderItem: RenderItem,
    wheelRenderItems: [RenderItem, RenderItem, RenderItem, RenderItem],
  ) {
    super();
    this.vehicle = vehicle;
    this.bodyNode = bodyNode;
    this.wheelNodes = wheelNodes;
    this.bodyRenderItem = bodyRenderItem;
    this.wheelRenderItems = wheelRenderItems;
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
