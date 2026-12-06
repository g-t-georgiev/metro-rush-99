import { Component, TransportKind } from '@metro/shared';
import type { Vec3 } from '@metro/sim/engine/math';
import { RaycastVehicle } from '@metro/sim/engine/physics';
import type { RenderItem } from '../engine/renderer';
import { TransformNode } from '@metro/sim/engine/scene';
import { PlaybackClock, SnapshotBuffer } from '../engine/snapshotBuffer';
import type { ChaseCameraController } from '../game/chaseCamera';

/*
 * Components only the client reads: what to draw, the camera rig and engine
 * voices. The simulation never adds or reads these (see components.ts).
 */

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

/** Mesh draw items owned by an entity. The render system draws every one while the entity is active. */
export class RenderableComponent extends Component {
  public static override readonly typeName = 'RenderableComponent';
  constructor(public readonly items: RenderItem[]) {
    super();
  }
}

/** A pedestrian's height, drawn as a scale on the shared body mesh. */
export class PedestrianBodyComponent extends Component {
  public static override readonly typeName = 'PedestrianBodyComponent';
  public readonly scale: Vec3;
  constructor(heightScale: number) {
    super();
    this.scale = { x: heightScale, y: heightScale, z: heightScale };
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
