import { Component, TransportKind } from '@metro/shared';
import { vec3, type Vec3 } from '@metro/sim/engine/math';
import { RaycastVehicle } from '@metro/sim/engine/physics';
import type { GPUMesh, RenderItem } from '../engine/renderer';
import { TransformNode } from '@metro/sim/engine/scene';
import { PlaybackClock, SnapshotBuffer } from '../engine/snapshotBuffer';
import type { ChaseCameraController } from '../game/chaseCamera';

/*
 * Components only the client reads: what to draw, the camera rig and engine
 * voices. The simulation never adds or reads these (see components.ts).
 */

import type { DetachablePartKey } from '@metro/sim/engine/physics';
import type { WheelLayout } from '../engine/vehicleMesh';

export interface PlayerModularVisualParts {
  glassRenderItem?: RenderItem | null;
  knuckleNodes: [TransformNode, TransformNode, TransformNode, TransformNode];
  rotorRenderItems: [RenderItem, RenderItem, RenderItem, RenderItem];
  caliperRenderItems: [RenderItem, RenderItem, RenderItem, RenderItem];
  suspensionArmNodes: [TransformNode, TransformNode, TransformNode, TransformNode];
  suspensionArmRenderItems: [RenderItem, RenderItem, RenderItem, RenderItem];
  kitRenderItems: Record<DetachablePartKey, RenderItem>;
}

/** How the player's car is drawn: scene nodes and mesh items, posed by the render system. */
export class PlayerVisualComponent extends Component {
  public static override readonly typeName = 'PlayerVisualComponent';
  public readonly vehicle: RaycastVehicle;
  public readonly bodyNode: TransformNode;
  public readonly wheelNodes: [TransformNode, TransformNode, TransformNode, TransformNode];
  public readonly knuckleNodes: [TransformNode, TransformNode, TransformNode, TransformNode] | null;
  public readonly suspensionArmNodes: [TransformNode, TransformNode, TransformNode, TransformNode] | null;
  public readonly shadowNode: TransformNode = new TransformNode();
  public readonly arrowNode: TransformNode = new TransformNode();
  public readonly cockpitNode: TransformNode = new TransformNode();
  public bodyRenderItem: RenderItem;
  public glassRenderItem: RenderItem | null;
  public wheelRenderItems: [RenderItem, RenderItem, RenderItem, RenderItem];
  public rotorRenderItems: [RenderItem, RenderItem, RenderItem, RenderItem] | null;
  public caliperRenderItems: [RenderItem, RenderItem, RenderItem, RenderItem] | null;
  public suspensionArmRenderItems: [RenderItem, RenderItem, RenderItem, RenderItem] | null;
  public kitRenderItems: Record<DetachablePartKey, RenderItem> | null;
  public shadowRenderItem: RenderItem;
  public arrowRenderItem: RenderItem;
  public cockpitRenderItem: RenderItem;
  public arrowVisible = false;
  /** Where this car's wheels are drawn; null draws them where the physics has them. */
  public wheelLayout: WheelLayout | null = null;
  /** The wheel a wreck lost (0..3), and how it leans on that corner (`LostWheelSystem`). */
  public lostWheel: number | null = null;
  public leanPitch = 0;
  public leanRoll = 0;

  constructor(
    vehicle: RaycastVehicle,
    bodyNode: TransformNode,
    wheelNodes: [TransformNode, TransformNode, TransformNode, TransformNode],
    bodyRenderItem: RenderItem,
    wheelRenderItems: [RenderItem, RenderItem, RenderItem, RenderItem],
    shadowRenderItem: RenderItem,
    arrowRenderItem: RenderItem,
    cockpitRenderItem: RenderItem,
    modular?: PlayerModularVisualParts,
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
    this.glassRenderItem = modular?.glassRenderItem ?? null;
    this.knuckleNodes = modular?.knuckleNodes ?? null;
    this.rotorRenderItems = modular?.rotorRenderItems ?? null;
    this.caliperRenderItems = modular?.caliperRenderItems ?? null;
    this.suspensionArmNodes = modular?.suspensionArmNodes ?? null;
    this.suspensionArmRenderItems = modular?.suspensionArmRenderItems ?? null;
    this.kitRenderItems = modular?.kitRenderItems ?? null;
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
  public readonly angularVelocity = vec3.create();
  public steerRad = 0;
  public wheelSpinRad = 0;
  public hasWheelSpin = false;
  public throttle = 0;
  public brake = 0;
  public headlightsOn = false;
  public headlightsKnown = false;
  /** Broken down for good: every lamp is out. */
  public wrecked = false;
  /** The wheel a wreck lost (0..3). */
  public lostWheel: number | null = null;
  /** Its police roof bar flashes (a cop in a replay). */
  public beaconOn = false;
  public remoteGhosted = false;
  public ghostReason: 'menu' | 'speedzone' | 'phase' | null = null;
  public phaseAgeSec = 0;
  public ghostAlpha = 0.38;
  public outOfBubble = false;
  public lastPacketAt = 0;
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
    this.ghostAlpha = ghost ? 0.5 : 0.38;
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

/** One gate over a checkpoint (client only): two posts and the bar between them, placed by `GateMarkerSystem`. */
export class GateMarkerComponent extends Component {
  public static override readonly typeName = 'GateMarkerComponent';
  public visible = false;

  constructor(
    public readonly items: readonly [left: RenderItem, right: RenderItem, bar: RenderItem],
    public readonly plainBar: GPUMesh,
    public readonly finishBar: GPUMesh,
  ) {
    super();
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
