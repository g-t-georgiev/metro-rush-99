import {
  ECSWorld,
  EntityId,
  GhostSampleDTO,
  PeerVehicleSnapshot,
  RoomPeerInfo,
  System,
  SystemContext,
} from '@metro/shared';
import { GameInputController } from '../engine/input';
import { clamp, Mat4, mat4, quat, vec3, Vec3 } from '@metro/sim/engine/math';
import { ParticleSystem } from '../engine/particles';
import { DetachablePartKey, intersectObb2D, ObbHit2D, restRideHeight } from '@metro/sim/engine/physics';
import { findVehicleSpec } from '@metro/sim/game/vehicles';
import type { WheelLayout } from '../engine/vehicleMesh';
import { WHEEL_RISE_M } from '../engine/wheelArches';
import { GPUMesh, InstancedMeshBatch, RenderItem, WebGL2Renderer } from '../engine/renderer';
import type { DecalRingBuffer } from '../engine/decalRingBuffer';
import { Camera, TransformNode } from '@metro/sim/engine/scene';
import { SnapshotBuffer } from '../engine/snapshotBuffer';
import { mirrorView } from '../game/mirrorLayout';
import { RealtimeClient } from '../network/RealtimeClient';
import {
  ActiveComponent,
  HelicopterComponent,
  KinematicBodyComponent,
  PoliceBrainComponent,
  PlayerVehicleComponent,
  TransformComponent,
  VehicleInputComponent,
} from '@metro/sim/ecs/components';
import {
  CameraRigComponent,
  MissionBeaconComponent,
  PlayerVisualComponent,
  RemoteVehicleComponent,
  RenderableComponent,
  ShadowCasterComponent,
} from './presentationComponents';
import { MissionResource } from '@metro/sim/ecs/resources';
import { beaconFlashes } from '@metro/sim/ecs/police/beacon';
import { CAR_LAMPS } from '@metro/sim/game/content/carLamps';
import { POLICE_TUNING } from '@metro/sim/game/content/policeTuning';
import { stoppingInputs } from '../game/autoStop';
import { beaconState } from '../game/carSignals';
import type { CityWorld } from '../game/cityBuilder';

const BEACON_RED = [1, 0.07, 0.055] as const;
const BEACON_BLUE = [0.08, 0.17, 1] as const;

export class InputSystem extends System {
  public readonly name = 'InputSystem';
  public override readonly phase = 'input' as const;
  private readonly controller: GameInputController;
  private readonly actions: {
    onResetVehicle: () => void;
    onResetProps: () => void;
    onCycleCamera: () => void;
    onToggleRetro: () => void;
    onToggleFog: () => void;
    onNextMission: () => void;
    onShiftUp: () => void;
    onShiftDown: () => void;
    onToggleTransmission: () => void;
    onToggleWideFov: () => void;
    onToggleMinimap: () => void;
    onToggleHeadlights: () => void;
    onCycleRadio: () => void;
    onHorn: () => void;
    onToggleRearViewMirror?: () => void;
    onOpenWorldMap?: () => void;
    onSignal?: (dir: -1 | 1) => void;
  };

  constructor(
    controller: GameInputController,
    actions: {
      onResetVehicle: () => void;
      onResetProps: () => void;
      onCycleCamera: () => void;
      onToggleRetro: () => void;
      onToggleFog: () => void;
      onNextMission: () => void;
      onShiftUp: () => void;
      onShiftDown: () => void;
      onToggleTransmission: () => void;
      onToggleWideFov: () => void;
      onToggleMinimap: () => void;
      onToggleHeadlights: () => void;
      onCycleRadio: () => void;
      onHorn: () => void;
      onToggleRearViewMirror?: () => void;
      onOpenWorldMap?: () => void;
      onSignal?: (dir: -1 | 1) => void;
    },
    private readonly forwardSpeedMs: () => number = () => 0,
  ) {
    super();
    this.controller = controller;
    this.actions = actions;
  }

  public update(world: ECSWorld): void {
    this.controller.beginStep();
    if (this.controller.wasPressed('resetVehicle')) this.actions.onResetVehicle();
    if (this.controller.wasPressed('resetProps')) this.actions.onResetProps();
    if (this.controller.wasPressed('cycleCamera')) this.actions.onCycleCamera();
    if (this.controller.wasPressed('toggleRetro')) this.actions.onToggleRetro();
    if (this.controller.wasPressed('toggleFog')) this.actions.onToggleFog();
    if (this.controller.wasPressed('nextMission')) this.actions.onNextMission();
    if (this.controller.wasPressed('shiftUp')) this.actions.onShiftUp();
    if (this.controller.wasPressed('shiftDown')) this.actions.onShiftDown();
    if (this.controller.wasPressed('toggleTransmission')) this.actions.onToggleTransmission();
    if (this.controller.wasPressed('toggleWideFov')) this.actions.onToggleWideFov();
    if (this.controller.wasPressed('toggleMinimap')) this.actions.onToggleMinimap();
    if (this.controller.wasPressed('toggleHeadlights')) this.actions.onToggleHeadlights();
    if (this.controller.wasPressed('cycleRadio')) this.actions.onCycleRadio();
    if (this.controller.wasPressed('horn')) this.actions.onHorn();
    if (this.controller.wasPressed('toggleRearViewMirror')) this.actions.onToggleRearViewMirror?.();
    if (this.controller.wasPressed('openWorldMap')) this.actions.onOpenWorldMap?.();
    if (this.controller.wasPressed('signalLeft')) this.actions.onSignal?.(-1);
    if (this.controller.wasPressed('signalRight')) this.actions.onSignal?.(1);

    const drive = this.controller.suspended ? stoppingInputs(this.forwardSpeedMs()) : this.controller.getDriveInputs();
    const entities = world.query(VehicleInputComponent);
    for (let i = 0; i < entities.length; i++) {
      const comp = world.requireComponent(entities[i], VehicleInputComponent);
      comp.inputs = drive;
    }
  }
}

export interface RemoteCarMeshes {
  body: GPUMesh;
  wheel: GPUMesh;
  texture: WebGLTexture;
}

/**
 * What a remote car or ghost looks like when its car is known: a white body
 * of that car's style (tinted by the player's colour), its wheels and where
 * they sit.
 */
export interface RemoteCarLook {
  body: GPUMesh;
  wheel: GPUMesh;
  wheels: WheelLayout;
}

/** Finds the look of a vehicle id; null keeps the default car. */
export type RemoteCarLookup = (vehicleId: string) => RemoteCarLook | null;

/** Puts a remote car (or ghost) in its own car: body and wheel meshes, wheel positions. */
export function dressRemoteCar(remote: RemoteVehicleComponent, look: RemoteCarLook): void {
  const w = look.wheels;
  remote.renderItems[0].mesh = look.body;
  const at: Array<[number, number]> = [
    [-w.trackX, w.frontZ],
    [w.trackX, w.frontZ],
    [-w.trackX, w.rearZ],
    [w.trackX, w.rearZ],
  ];
  for (let i = 0; i < 4; i++) {
    remote.renderItems[i + 1].mesh = look.wheel;
    vec3.set(remote.wheelNodes[i].position, at[i][0], w.centerY, at[i][1]);
  }
}

/** Another car drawn in the world without physics: a remote player's, or a time trial's ghost. */
export function spawnRemoteCar(
  world: ECSWorld,
  meshes: RemoteCarMeshes,
  car: { peerId: string; name: string; color: [number, number, number]; tint: [number, number, number, number]; ghost?: boolean },
): EntityId {
  const eid = world.createEntity();
  const tf = new TransformComponent();
  vec3.set(tf.position, -30, 0.85, 68);
  vec3.copy(tf.prevPosition, tf.position);

  const bodyNode = new TransformNode();
  tf.node.addChild(bodyNode);

  const wheelNodes: [TransformNode, TransformNode, TransformNode, TransformNode] = [
    new TransformNode(),
    new TransformNode(),
    new TransformNode(),
    new TransformNode(),
  ];
  const offsets: Array<[number, number, number]> = [
    [-0.85, -0.22, -1.32],
    [0.85, -0.22, -1.32],
    [-0.87, -0.22, 1.32],
    [0.87, -0.22, 1.32],
  ];
  for (let i = 0; i < 4; i++) {
    vec3.set(wheelNodes[i].position, offsets[i][0], offsets[i][1], offsets[i][2]);
    tf.node.addChild(wheelNodes[i]);
  }

  const renderItems: RenderItem[] = [
    {
      mesh: meshes.body,
      texture: meshes.texture,
      worldMatrix: bodyNode.worldMatrix,
      tint: car.tint,
      // Own vector: the render pass writes into it, so it must never alias tf.position.
      boundingCenter: vec3.clone(tf.position),
      boundingScale: 2.8,
      reflectStrength: 0.35,
      materialKind: 'car_paint',
      // A ghost is only a guide: it throws no shadow.
      castShadow: !car.ghost,
    },
  ];
  for (let i = 0; i < 4; i++) {
    renderItems.push({
      mesh: meshes.wheel,
      texture: meshes.texture,
      worldMatrix: wheelNodes[i].worldMatrix,
      tint: [1, 1, 1, car.tint[3]],
      boundingCenter: vec3.clone(tf.position),
      boundingScale: 2.2,
      materialKind: 'car_paint',
      castShadow: !car.ghost,
    });
  }

  world
    .addComponent(eid, TransformComponent, tf)
    .addComponent(
      eid,
      RemoteVehicleComponent,
      new RemoteVehicleComponent(car.peerId, car.name, car.color, bodyNode, wheelNodes, renderItems, car.ghost ?? false),
    );
  return eid;
}

/**
 * Drives the time trial's ghost (if any) along its recorded track on the
 * mission clock: on the start line until the clock starts, then where the
 * ghost was at that time, and on past the finish at the same pace.
 */
const ghostFwdPrev = vec3.create();
const ghostFwdCurr = vec3.create();
const netObbHit: ObbHit2D = { nx: 1, nz: 0, pen: 0, cx: 0, cz: 0 };

export class GhostPlaybackSystem extends System {
  public readonly name = 'GhostPlaybackSystem';
  public override readonly phase = 'gameplay' as const;
  private readonly buffer = new SnapshotBuffer(Number.POSITIVE_INFINITY);
  private entity: EntityId | null = null;
  private t = 0;

  constructor(
    private readonly meshes: RemoteCarMeshes,
    private readonly lookOf: RemoteCarLookup = () => null,
  ) {
    super();
  }

  /** Shows `samples` as the ghost named `name` (in its car when `vehicleId` is known), or removes the ghost with null. */
  public show(world: ECSWorld, ghost: { name: string; vehicleId?: string; samples: readonly GhostSampleDTO[] } | null): void {
    if (this.entity !== null) world.destroyEntity(this.entity);
    this.entity = null;
    this.buffer.clear();
    this.t = 0;
    if (!ghost || ghost.samples.length === 0) return;
    for (const s of ghost.samples) {
      this.buffer.push({
        t: s.t,
        position: vec3.create(s.position[0], s.position[1], s.position[2]),
        rotation: { x: s.rotation[0], y: s.rotation[1], z: s.rotation[2], w: s.rotation[3] },
        velocity: vec3.create(s.velocity[0], s.velocity[1], s.velocity[2]),
      });
    }
    this.entity = spawnRemoteCar(world, this.meshes, {
      peerId: 'ghost',
      name: `Ghost · ${ghost.name}`,
      color: GHOST_TINT_RGB,
      // See-through: a guide to race, not a car to hit.
      tint: [...GHOST_TINT_RGB, 0.5],
      ghost: true,
    });
    const look = ghost.vehicleId ? this.lookOf(ghost.vehicleId) : null;
    if (look) dressRemoteCar(world.requireComponent(this.entity, RemoteVehicleComponent), look);
    const tf = world.requireComponent(this.entity, TransformComponent);
    this.buffer.sample(0, tf.position, tf.rotation);
    vec3.copy(tf.prevPosition, tf.position);
    quat.copy(tf.prevRotation, tf.rotation);
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    if (this.entity === null) return;
    const missions = world.getResource(MissionResource)?.manager;
    const tf = world.getComponent(this.entity, TransformComponent);
    const remote = world.getComponent(this.entity, RemoteVehicleComponent);
    if (!missions || !tf || !remote) return;
    const state = missions.state;
    if (state === 'idle') this.t = 0;
    else if (state === 'active') this.t = missions.elapsed;
    else this.t += ctx.dt;
    vec3.copy(tf.prevPosition, tf.position);
    quat.copy(tf.prevRotation, tf.rotation);
    this.buffer.sample(this.t, tf.position, tf.rotation);
    const dx = tf.position.x - tf.prevPosition.x;
    const dz = tf.position.z - tf.prevPosition.z;
    const speed = Math.hypot(dx, tf.position.y - tf.prevPosition.y, dz) / Math.max(ctx.dt, 1e-6);
    remote.speedKmh = speed * 3.6;
    quat.getForward(ghostFwdPrev, tf.prevRotation);
    quat.getForward(ghostFwdCurr, tf.rotation);
    const forwardSign = dx * ghostFwdCurr.x + dz * ghostFwdCurr.z >= -0.02 ? 1 : -1;
    remote.wheelSpinAngle -= forwardSign * (speed / 0.36) * ctx.dt;
    const prevYaw = Math.atan2(-ghostFwdPrev.x, -ghostFwdPrev.z);
    const currYaw = Math.atan2(-ghostFwdCurr.x, -ghostFwdCurr.z);
    let dYaw = currYaw - prevYaw;
    if (dYaw > Math.PI) dYaw -= Math.PI * 2;
    else if (dYaw < -Math.PI) dYaw += Math.PI * 2;
    const yawRate = dYaw / Math.max(ctx.dt, 1e-4);
    const targetSteer = speed > 0.6 ? clamp((yawRate / Math.max(speed * 0.45, 2.5)) * 0.9, -0.46, 0.46) : 0;
    remote.steerRad += (targetSteer - remote.steerRad) * Math.min(1, ctx.dt * 12);
  }
}

/** Pale blue-white: a ghost is nobody's car colour. */
const GHOST_TINT_RGB: [number, number, number] = [0.7, 0.88, 1];

export class NetworkSyncSystem extends System {
  public readonly name = 'NetworkSyncSystem';
  public override readonly phase = 'gameplay' as const;
  private readonly realtime: RealtimeClient;
  private readonly remoteBodyMesh: GPUMesh;
  private readonly remoteWheelMesh: GPUMesh;
  private readonly whiteTexture: WebGLTexture;
  private readonly peerEntityMap = new Map<string, EntityId>();

  private seq = 0;
  private sendTimer = 0;
  private readonly sendInterval = 1 / 20;
  private worldRef: ECSWorld | null = null;
  /** Local time, seconds: remote cars are drawn by it. */
  private readonly now = (): number => performance.now() / 1000;

  constructor(
    realtime: RealtimeClient,
    remoteBodyMesh: GPUMesh,
    remoteWheelMesh: GPUMesh,
    whiteTexture: WebGLTexture,
    /** The player's car id, sent with each state so others see and hear its car. */
    private readonly vehicleId: () => string = () => 'kestrel_gt',
    private readonly lookOf: RemoteCarLookup = () => null,
    private readonly localGhostReason: () => 'menu' | 'speedzone' | null = () => null,
    private readonly headlightsEnabled: () => boolean = () => false,
  ) {
    super();
    this.realtime = realtime;
    this.remoteBodyMesh = remoteBodyMesh;
    this.remoteWheelMesh = remoteWheelMesh;
    this.whiteTexture = whiteTexture;
  }

  public override onAttach(world: ECSWorld): void {
    this.worldRef = world;
    this.realtime.onPeerJoined = (peer) => this.spawnPeerEntity(peer);
    this.realtime.onPeerLeft = (peerId) => this.despawnPeerEntity(peerId);
    this.realtime.onPeerSnapshot = (snap) => this.applyPeerSnapshot(snap);
  }

  public override onDetach(): void {
    this.realtime.onPeerJoined = null;
    this.realtime.onPeerLeft = null;
    this.realtime.onPeerSnapshot = null;
    this.peerEntityMap.clear();
    this.worldRef = null;
  }

  private spawnPeerEntity(peer: RoomPeerInfo): void {
    const world = this.worldRef;
    if (!world || this.peerEntityMap.has(peer.peerId)) return;
    const tint: [number, number, number, number] = [
      clamp(peer.color[0] * 1.05, 0.2, 1),
      clamp(peer.color[1] * 1.05, 0.2, 1),
      clamp(peer.color[2] * 1.05, 0.2, 1),
      0.38,
    ];
    const eid = spawnRemoteCar(world, { body: this.remoteBodyMesh, wheel: this.remoteWheelMesh, texture: this.whiteTexture }, {
      peerId: peer.peerId,
      name: peer.name,
      color: peer.color,
      tint,
    });
    const remote = world.getComponent(eid, RemoteVehicleComponent);
    if (remote) {
      remote.outOfBubble = true;
      remote.ghostAlpha = 0;
      remote.lastPacketAt = 0;
    }
    this.peerEntityMap.set(peer.peerId, eid);
  }

  private despawnPeerEntity(peerId: string): void {
    const eid = this.peerEntityMap.get(peerId);
    if (eid !== undefined && this.worldRef) {
      this.worldRef.destroyEntity(eid);
    }
    this.peerEntityMap.delete(peerId);
  }

  private applyPeerSnapshot(snap: PeerVehicleSnapshot): void {
    const world = this.worldRef;
    if (!world) return;
    let eid = this.peerEntityMap.get(snap.peerId);
    if (eid === undefined) {
      this.spawnPeerEntity({
        peerId: snap.peerId,
        name: snap.name,
        color: snap.color,
        joinedAt: snap.timestamp,
      });
      eid = this.peerEntityMap.get(snap.peerId);
    }
    if (eid === undefined) return;
    const remote = world.getComponent(eid, RemoteVehicleComponent);
    if (!remote) return;

    const firstPacket = remote.lastPacketAt === 0;
    const nowSec = this.now();
    if (remote.outOfBubble) {
      remote.phaseAgeSec = 0;
      remote.outOfBubble = false;
    }
    remote.lastPacketAt = nowSec;
    if (firstPacket) {
      const tf = world.getComponent(eid, TransformComponent);
      if (tf) {
        vec3.set(tf.position, snap.position.x, snap.position.y, snap.position.z);
        vec3.copy(tf.prevPosition, tf.position);
        tf.rotation.x = snap.rotation.x;
        tf.rotation.y = snap.rotation.y;
        tf.rotation.z = snap.rotation.z;
        tf.rotation.w = snap.rotation.w;
        quat.copy(tf.prevRotation, tf.rotation);
        vec3.copy(tf.node.position, tf.position);
        quat.copy(tf.node.rotation, tf.rotation);
        tf.node.updateWorldMatrix();
        for (let r = 0; r < remote.renderItems.length; r++) {
          vec3.copy(remote.renderItems[r].boundingCenter, tf.position);
        }
      }
    }

    const t = snap.timestamp / 1000;
    remote.clock.observe(t, nowSec);
    remote.buffer.push({
      t,
      position: vec3.create(snap.position.x, snap.position.y, snap.position.z),
      rotation: { x: snap.rotation.x, y: snap.rotation.y, z: snap.rotation.z, w: snap.rotation.w },
      velocity: vec3.create(snap.velocity.x, snap.velocity.y, snap.velocity.z),
    });
    remote.speedKmh = snap.speedKmh;
    remote.isDrifting = snap.isDrifting;
    if (snap.angularVelocity) {
      vec3.set(remote.angularVelocity, snap.angularVelocity.x, snap.angularVelocity.y, snap.angularVelocity.z);
    }
    if (typeof snap.steerRad === 'number') remote.steerRad = snap.steerRad;
    if (typeof snap.wheelSpinRad === 'number') {
      remote.wheelSpinRad = snap.wheelSpinRad;
      remote.hasWheelSpin = true;
    }
    if (typeof snap.throttle === 'number') remote.throttle = snap.throttle;
    if (typeof snap.brake === 'number') remote.brake = snap.brake;
    if (typeof snap.headlights === 'boolean') {
      remote.headlightsOn = snap.headlights;
      remote.headlightsKnown = true;
    }
    remote.remoteGhosted = Boolean(snap.ghosted);
    remote.ghostReason = snap.ghostReason ?? (snap.ghosted ? 'phase' : null);

    if (typeof snap.vehicleId === 'string' && snap.vehicleId !== remote.vehicleId) {
      remote.vehicleId = snap.vehicleId;
      const look = this.lookOf(snap.vehicleId);
      if (look) dressRemoteCar(remote, look);
    }
    remote.transport = snap.transport;
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const players = world.query(PlayerVehicleComponent);
    const localPlayer = players.length > 0 ? world.requireComponent(players[0], PlayerVehicleComponent).vehicle : null;
    const localGhostReason = this.localGhostReason();
    const localGhosted = localGhostReason !== null;

    this.sendTimer += ctx.dt;
    if (this.sendTimer >= this.sendInterval) {
      this.sendTimer = 0;
      if (localPlayer) {
        const inp = world.getComponent(players[0], VehicleInputComponent)?.inputs;
        const status = this.realtime.getStatus();
        const steerRad = (localPlayer.wheels[0].steerAngle + localPlayer.wheels[1].steerAngle) * 0.5;
        this.realtime.broadcastTelemetry({
          name: status.callsign,
          color: [0.92, 0.22, 0.14],
          position: { x: localPlayer.position.x, y: localPlayer.position.y, z: localPlayer.position.z },
          rotation: {
            x: localPlayer.rotation.x,
            y: localPlayer.rotation.y,
            z: localPlayer.rotation.z,
            w: localPlayer.rotation.w,
          },
          velocity: { x: localPlayer.velocity.x, y: localPlayer.velocity.y, z: localPlayer.velocity.z },
          angularVelocity: {
            x: localPlayer.angularVelocity.x,
            y: localPlayer.angularVelocity.y,
            z: localPlayer.angularVelocity.z,
          },
          steerRad,
          wheelSpinRad: localPlayer.wheels[2].spinAngle,
          throttle: inp?.throttle ?? 0,
          brake: inp?.brake ?? 0,
          headlights: this.headlightsEnabled(),
          ghosted: localGhosted,
          ...(localGhostReason ? { ghostReason: localGhostReason } : {}),
          speedKmh: Math.round(Math.abs(localPlayer.forwardSpeedMs) * 3.6),
          isDrifting: localPlayer.isDrifting,
          vehicleId: this.vehicleId(),
          propsSmashed: localPlayer.propsSmashed,
          seq: ++this.seq,
          timestamp: Date.now(),
        });
      }
    }

    const nowSec = this.now();
    const remotes = world.query(RemoteVehicleComponent, TransformComponent);
    for (let i = 0; i < remotes.length; i++) {
      const id = remotes[i];
      const remote = world.requireComponent(id, RemoteVehicleComponent);
      if (remote.ghost) {
        remote.ghostAlpha = 0.5;
        continue;
      }
      const tf = world.requireComponent(id, TransformComponent);

      vec3.copy(tf.prevPosition, tf.position);
      quat.copy(tf.prevRotation, tf.rotation);
      // Drawn a little in the past, between states already here (see snapshotBuffer.ts).
      remote.buffer.sample(remote.clock.renderTime(nowSec), tf.position, tf.rotation);

      remote.phaseAgeSec += ctx.dt;
      const staleSec = remote.lastPacketAt > 0 ? nowSec - remote.lastPacketAt : 0;
      if (remote.lastPacketAt > 0 && staleSec > 1.8) {
        remote.outOfBubble = true;
      }
      const targetAlpha = remote.outOfBubble
        ? 0.0
        : remote.remoteGhosted
          ? 0.38
          : remote.phaseAgeSec < 0.95
            ? 0.42
            : 1.0;
      remote.ghostAlpha += (targetAlpha - remote.ghostAlpha) * Math.min(1, ctx.dt * 7.5);

      if (remote.hasWheelSpin) {
        remote.wheelSpinAngle = remote.wheelSpinRad;
      } else {
        remote.wheelSpinAngle -= (remote.speedKmh / 3.6 / 0.36) * ctx.dt;
      }

      // Non-solid ghosting: skip collision impulses if either peer is ghosted or fading through a bubble boundary.
      // Tight 2D OBB SAT collision matching each vehicle's visual dimensions.
      if (
        localPlayer &&
        !localGhosted &&
        !remote.remoteGhosted &&
        !remote.outOfBubble &&
        remote.ghostAlpha >= 0.92
      ) {
        const dy = localPlayer.position.y - tf.position.y;
        if (Math.abs(dy) < 2.2) {
          quat.getForward(ghostFwdCurr, localPlayer.rotation);
          const pLen = Math.hypot(ghostFwdCurr.x, ghostFwdCurr.z) || 1;
          const pFx = ghostFwdCurr.x / pLen;
          const pFz = ghostFwdCurr.z / pLen;
          quat.getForward(ghostFwdPrev, tf.rotation);
          const rLen = Math.hypot(ghostFwdPrev.x, ghostFwdPrev.z) || 1;
          const rFx = ghostFwdPrev.x / rLen;
          const rFz = ghostFwdPrev.z / rLen;
          const remoteSpec = findVehicleSpec(remote.vehicleId ?? 'kestrel_gt');
          const rHalfW = (remoteSpec?.halfWidth ?? 0.94) * 0.95;
          const rHalfL = (remoteSpec?.halfLength ?? 2.15) * 0.95;
          if (
            intersectObb2D(
              localPlayer.position.x,
              localPlayer.position.z,
              pFx,
              pFz,
              localPlayer.config.halfWidth * 0.95,
              localPlayer.config.halfLength * 0.95,
              tf.position.x,
              tf.position.z,
              rFx,
              rFz,
              rHalfW,
              rHalfL,
              netObbHit,
            )
          ) {
            // nx, nz point from localPlayer toward remote; push localPlayer out along -n.
            const { nx, nz, pen, cx, cz } = netObbHit;
            localPlayer.position.x -= nx * pen * 0.52;
            localPlayer.position.z -= nz * pen * 0.52;
            const velIntoRemote = localPlayer.velocity.x * nx + localPlayer.velocity.z * nz;
            if (velIntoRemote > 0) {
              const impulse = velIntoRemote * 1.25;
              localPlayer.velocity.x -= nx * impulse;
              localPlayer.velocity.z -= nz * impulse;
              const rx = cx - localPlayer.position.x;
              const rz = cz - localPlayer.position.z;
              const leverYaw = rx * (-nz * impulse) - rz * (-nx * impulse);
              localPlayer.angularVelocity.y += clamp(leverYaw * 0.08, -2.5, 2.5);
            }
          }
        }
      }
    }
  }
}

const AXIS_X: Readonly<Vec3> = { x: 1, y: 0, z: 0 };
const KIT_KEYS: readonly DetachablePartKey[] = ['frontBumper', 'rearBumper', 'spoiler', 'hood'];

function pushAll<T>(out: T[], from: readonly T[]): void {
  for (let i = 0; i < from.length; i++) out.push(from[i]);
}

export class WebGLRenderSystem extends System {
  public readonly name = 'WebGLRenderSystem';
  private readonly items: RenderItem[] = [];
  private readonly batches: InstancedMeshBatch[] = [];
  private readonly scratch = {
    interpPos: vec3.create(),
    interpRot: quat.identity(),
    steerQ: quat.identity(),
    spinQ: quat.identity(),
    flipQ: quat.identity(),
    steeredFlip: quat.identity(),
    knuckleRot: quat.identity(),
    armRot: quat.identity(),
    fwd: vec3.create(),
    /** The player's drawn pose, kept for the mirror: interpPos/fwd are reused for every other car after the player. */
    mirrorPos: vec3.create(),
    mirrorFwd: vec3.create(),
    flatQ: quat.identity(),
    shadowPos: vec3.create(),
    shadowScale: vec3.create(),
  };
  private readonly renderer: WebGL2Renderer;
  private readonly camera: Camera;
  private readonly particles: ParticleSystem;
  private readonly city: CityWorld;
  private readonly decals?: DecalRingBuffer;
  private readonly streetFinish?: () => { x: number; z: number } | null;
  private readonly forwardTmp = vec3.create();
  private readonly streamForwardTmp = vec3.create();

  constructor(
    renderer: WebGL2Renderer,
    camera: Camera,
    particles: ParticleSystem,
    city: CityWorld,
    decals?: DecalRingBuffer,
    streetFinish?: () => { x: number; z: number } | null,
  ) {
    super();
    this.renderer = renderer;
    this.camera = camera;
    this.particles = particles;
    this.city = city;
    this.decals = decals;
    this.streetFinish = streetFinish;
  }

  /** The beacon over the mission's next target (or active H2H finish) and the arrow over the player's roof. */
  private poseMissionMarkers(world: ECSWorld, elapsedTime: number): void {
    const players = world.query(PlayerVisualComponent);
    const beacons = world.query(MissionBeaconComponent);
    const missions = world.getResource(MissionResource);
    if (players.length === 0 || beacons.length === 0 || !missions) return;
    const pComp = world.requireComponent(players[0], PlayerVisualComponent);
    const { vehicle } = pComp;
    const beacon = world.requireComponent(beacons[0], MissionBeaconComponent);
    quat.getForward(this.forwardTmp, vehicle.rotation);
    const hud = missions.manager.getHudState(vehicle.position, this.forwardTmp);
    const camRig = world.getComponent(players[0], CameraRigComponent);
    if (camRig?.controller.isOverridden) {
      beacon.visible = false;
      pComp.arrowVisible = false;
      return;
    }
    const targetPos =
      hud.targetPosition && (hud.status === 'active' || hud.status === 'idle')
        ? hud.targetPosition
        : (this.streetFinish?.() ?? null);
    if (targetPos) {
      beacon.visible = true;
      const bob = Math.sin(elapsedTime * 4) * 0.7;
      vec3.set(beacon.beaconNode.position, targetPos.x, 7.5 + bob, targetPos.z);
      quat.fromEulerYXZ(beacon.beaconNode.rotation, elapsedTime * 1.8, 0, 0);
      mat4.fromPositionQuatScale(beacon.beaconItem.worldMatrix, beacon.beaconNode.position, beacon.beaconNode.rotation, { x: 1, y: 1, z: 1 });
      vec3.copy(beacon.beaconItem.boundingCenter, beacon.beaconNode.position);

      // The floating arrow above the player's roof points at the checkpoint or H2H finish.
      pComp.arrowVisible = true;
      const targetYaw = Math.atan2(vehicle.position.x - targetPos.x, vehicle.position.z - targetPos.z);
      vec3.set(
        pComp.arrowNode.position,
        vehicle.position.x,
        vehicle.position.y + vehicle.config.halfHeight * 2.4 + 1.2 + Math.sin(elapsedTime * 5) * 0.12,
        vehicle.position.z,
      );
      quat.fromEulerYXZ(pComp.arrowNode.rotation, targetYaw, 0, 0);
      mat4.fromPositionQuatScale(pComp.arrowRenderItem.worldMatrix, pComp.arrowNode.position, pComp.arrowNode.rotation, { x: 1, y: 1, z: 1 });
      vec3.copy(pComp.arrowRenderItem.boundingCenter, pComp.arrowNode.position);
    } else {
      beacon.visible = false;
      pComp.arrowVisible = false;
    }
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    // 4-Stage Frame Pipeline (PDF 02):
    //   Stage 1 (Sample Inputs & World Data) & Stage 2 (Step Physics & Collisions) run in fixedUpdate (`stepFixed`).
    //   Stage 3 (Update Scene Transforms & State) and Stage 4 (Cull, Select LODs & Render) execute here.
    // Reused every frame: clearing keeps the capacity, so a frame allocates nothing here.
    const items = this.items;
    items.length = 0;
    const batches = this.batches;
    batches.length = 0;
    batches.push(this.particles.batch);

    if (this.decals) {
      batches.push(this.decals.batch);
    }

    // --- Stage 3: Update Scene Transforms, Streaming & Shader State ---
    {
      const { city } = this;
      city.updateVisuals(ctx.elapsedTime);
      city.updatePropInstances(ctx.alpha);
      if (city.updateStreaming) {
        const players = world.query(PlayerVehicleComponent);
        const camRig = players.length > 0 ? world.getComponent(players[0], CameraRigComponent) : undefined;
        if (players.length > 0 && !camRig?.controller.isOverridden) {
          const v = world.requireComponent(players[0], PlayerVehicleComponent).vehicle;
          quat.getForward(this.streamForwardTmp, v.rotation);
          city.updateStreaming(
            v.position,
            v.velocity,
            this.streamForwardTmp,
            this.camera.position,
            this.renderer.graphicsQuality !== 'low',
          );
        } else {
          vec3.set(
            this.streamForwardTmp,
            this.camera.target.x - this.camera.position.x,
            this.camera.target.y - this.camera.position.y,
            this.camera.target.z - this.camera.position.z,
          );
          const fwdLen = Math.hypot(this.streamForwardTmp.x, this.streamForwardTmp.z) || 1;
          this.streamForwardTmp.x /= fwdLen;
          this.streamForwardTmp.y = 0;
          this.streamForwardTmp.z /= fwdLen;
          city.updateStreaming(
            this.camera.position,
            { x: 0, y: 0, z: 0 },
            this.streamForwardTmp,
            this.camera.position,
            this.renderer.graphicsQuality !== 'low',
          );
        }
      }
      pushAll(items, city.staticRenderItems);
      pushAll(items, city.streamedRenderItems);
      if (city.circuitActive) {
        pushAll(items, city.circuitRenderItems);
      }
      // Lamp heads glow once the street lights come on.
      city.lampHeadBatch.emissive = this.renderer.environment.streetLights * 0.9;
      pushAll(batches, city.batches);
    }

    this.poseMissionMarkers(world, ctx.elapsedTime);
    const beacons = world.query(MissionBeaconComponent);
    for (let i = 0; i < beacons.length; i++) {
      const b = world.requireComponent(beacons[i], MissionBeaconComponent);
      if (b.visible) {
        items.push(b.beaconItem);
      }
    }

    // Blob shadows only where the sun's shadow map is off (low quality).
    const blobShadows = !this.renderer.shadowsMapped;

    // AI agents: every renderable entity that isn't switched off by a density slider.
    const aiHeadlights = this.renderer.environment.carLights > 0.01 ? 1 : 0;
    const renderables = world.query(RenderableComponent);
    for (let i = 0; i < renderables.length; i++) {
      const id = renderables[i];
      if (world.getComponent(id, ActiveComponent)?.active === false) continue;
      const rItems = world.requireComponent(id, RenderableComponent).items;
      if (world.hasComponent(id, KinematicBodyComponent)) {
        const cop = world.getComponent(id, PoliceBrainComponent);
        const hl = cop?.wrecked ? -1 : cop?.chasing ? 1 : aiHeadlights;
        for (let k = 0; k < rItems.length; k++) rItems[k].headlightsOn = hl;
      }
      pushAll(items, rItems);
      const shadow = world.getComponent(id, ShadowCasterComponent);
      if (shadow && blobShadows) items.push(shadow.item);
    }

    const players = world.query(PlayerVisualComponent, TransformComponent);
    const {
      interpPos,
      interpRot,
      steerQ,
      spinQ,
      flipQ,
      steeredFlip,
      knuckleRot,
      armRot,
      fwd,
      flatQ,
      shadowPos,
      shadowScale,
    } = this.scratch;

    let brakeGlow = 0;
    for (let i = 0; i < players.length; i++) {
      const id = players[i];
      const car = world.requireComponent(id, PlayerVisualComponent);
      const tf = world.requireComponent(id, TransformComponent);
      const vInput = world.getComponent(id, VehicleInputComponent);
      if (vInput) {
        const inp = vInput.inputs;
        const revOrStop = inp.brake > 0.05 && car.vehicle.forwardSpeedMs >= -0.4;
        const reversing = car.vehicle.forwardSpeedMs < -0.5;
        brakeGlow = clamp(
          Math.max(revOrStop ? inp.brake : 0, inp.handbrake ? 0.9 : 0, reversing ? 0.55 : 0),
          0,
          1,
        );
      }

      vec3.lerp(interpPos, tf.prevPosition, tf.position, ctx.alpha);
      quat.slerp(interpRot, tf.prevRotation, tf.rotation, ctx.alpha);

      vec3.copy(tf.node.position, interpPos);
      quat.copy(tf.node.rotation, interpRot);

      // Push localized 4-quadrant deformation into shader uniforms + subtle chassis crush.
      const dl = car.vehicle.deformLevels;
      const dmgRatio = 1 - car.vehicle.health / car.vehicle.maxHealth;
      const squashZ = 1 - (dl[0] + dl[1]) * 0.04;
      const squashX = 1 - (dl[2] + dl[3]) * 0.035;
      vec3.set(car.bodyNode.scale, squashX, 1, squashZ);
      quat.fromEulerYXZ(car.bodyNode.rotation, 0, car.vehicle.visualPitch + car.leanPitch, car.vehicle.visualRoll + car.leanRoll);

      const syncDeform = (item: RenderItem): void => {
        if (!item.deform) item.deform = [dl[0], dl[1], dl[2], dl[3]];
        else {
          item.deform[0] = dl[0];
          item.deform[1] = dl[1];
          item.deform[2] = dl[2];
          item.deform[3] = dl[3];
        }
      };
      syncDeform(car.bodyRenderItem);
      if (car.glassRenderItem) syncDeform(car.glassRenderItem);
      if (car.kitRenderItems) {
        for (let k = 0; k < KIT_KEYS.length; k++) {
          const kItem = car.kitRenderItems[KIT_KEYS[k]];
          syncDeform(kItem);
          kItem.mudGrime = car.bodyRenderItem.mudGrime ?? 0;
        }
      }

      const tintShade = 1 - dmgRatio * 0.35;
      const bodyTint = car.bodyRenderItem.tint;
      bodyTint[0] = tintShade;
      bodyTint[1] = tintShade * (1 - dmgRatio * 0.12);
      bodyTint[2] = tintShade * (1 - dmgRatio * 0.15);
      bodyTint[3] = 1;

      // Drawn inside the arches the body has for them (the physics keeps its own track and travel).
      const drawnWheelX = (x: number) => (car.wheelLayout ? Math.sign(x) * car.wheelLayout.trackX : x);
      const maxWheelY = car.wheelLayout ? car.wheelLayout.centerY + WHEEL_RISE_M : Infinity;
      if (car.knuckleNodes && car.suspensionArmNodes) {
        // Articulated steering knuckles (calipers + wheel+rotor child) & suspension wishbones.
        for (let wIdx = 0; wIdx < 4; wIdx++) {
          const w = car.vehicle.wheels[wIdx];
          const kNode = car.knuckleNodes[wIdx];
          vec3.set(kNode.position, drawnWheelX(w.localOffset.x), Math.min(w.visualYOffset, maxWheelY), w.localOffset.z);
          quat.fromEulerYXZ(
            knuckleRot,
            w.toeRad + (w.sideSign < 0 ? Math.PI : 0),
            0,
            -w.camberRad * w.sideSign,
          );
          quat.copy(kNode.rotation, knuckleRot);

          const wNode = car.wheelNodes[wIdx];
          vec3.set(wNode.position, 0, 0, 0);
          quat.fromAxisAngle(wNode.rotation, AXIS_X, w.sideSign < 0 ? -w.spinAngle : w.spinAngle);

          const armNode = car.suspensionArmNodes[wIdx];
          vec3.set(armNode.position, drawnWheelX(w.localOffset.x) * 0.96, Math.min(w.visualYOffset, maxWheelY), w.localOffset.z);
          quat.fromEulerYXZ(
            armRot,
            w.sideSign < 0 ? Math.PI : 0,
            0,
            (w.suspensionCompression - 0.35) * 0.45,
          );
          quat.copy(armNode.rotation, armRot);
        }
      } else {
        for (let wIdx = 0; wIdx < 4; wIdx++) {
          const w = car.vehicle.wheels[wIdx];
          const wNode = car.wheelNodes[wIdx];
          vec3.set(wNode.position, drawnWheelX(w.localOffset.x), Math.min(w.visualYOffset, maxWheelY), w.localOffset.z);
          quat.fromEulerYXZ(steerQ, w.steerAngle, 0, 0);
          if (w.localOffset.x < 0) {
            quat.fromEulerYXZ(flipQ, Math.PI, 0, 0);
            quat.multiply(steeredFlip, steerQ, flipQ);
            quat.fromAxisAngle(spinQ, AXIS_X, -w.spinAngle);
            quat.multiply(wNode.rotation, steeredFlip, spinQ);
          } else {
            quat.fromAxisAngle(spinQ, AXIS_X, w.spinAngle);
            quat.multiply(wNode.rotation, steerQ, spinQ);
          }
        }
      }

      tf.node.updateWorldMatrix();

      // Update headlight uniform pos/dir from player forward
      quat.getForward(fwd, interpRot);
      vec3.copy(this.scratch.mirrorPos, interpPos);
      vec3.copy(this.scratch.mirrorFwd, fwd);
      const hp = this.renderer.headlightPos;
      hp[0] = interpPos.x + fwd.x * 1.8;
      hp[1] = interpPos.y + 0.7;
      hp[2] = interpPos.z + fwd.z * 1.8;
      const hd = this.renderer.headlightDir;
      hd[0] = fwd.x;
      hd[1] = fwd.y - 0.06;
      hd[2] = fwd.z;

      if (blobShadows) {
        // Ground projected shadow blob, on whatever the wheels stand on (a deck stands above the street).
        const yaw = Math.atan2(-fwd.x, -fwd.z);
        quat.fromEulerYXZ(flatQ, yaw, 0, 0);
        const groundY = Math.max(0, interpPos.y - restRideHeight(car.vehicle.config));
        vec3.set(shadowPos, interpPos.x, groundY + 0.048, interpPos.z);
        vec3.set(shadowScale, car.vehicle.config.halfWidth * 2.3, 1, car.vehicle.config.halfLength * 2.15);
        mat4.fromPositionQuatScale(car.shadowRenderItem.worldMatrix, shadowPos, flatQ, shadowScale);
        vec3.set(car.shadowRenderItem.boundingCenter, interpPos.x, groundY + 0.05, interpPos.z);
        items.push(car.shadowRenderItem);
      }

      const pushExteriorAssemblies = (): void => {
        if (car.kitRenderItems) {
          for (let k = 0; k < KIT_KEYS.length; k++) {
            const key = KIT_KEYS[k];
            if (car.vehicle.detachedParts[key]) continue;
            const kItem = car.kitRenderItems[key];
            kItem.shadowOnly = false;
            vec3.copy(kItem.boundingCenter, interpPos);
            items.push(kItem);
          }
        }
        for (let wIdx = 0; wIdx < 4; wIdx++) {
          if (wIdx === car.lostWheel) continue;
          const wm = car.wheelNodes[wIdx].worldMatrix;
          vec3.set(car.wheelRenderItems[wIdx].boundingCenter, wm[12], wm[13], wm[14]);
          items.push(car.wheelRenderItems[wIdx]);

          if (car.rotorRenderItems) {
            const rItem = car.rotorRenderItems[wIdx];
            rItem.brakeHeat = car.vehicle.wheels[wIdx].brakeHeat;
            vec3.set(rItem.boundingCenter, wm[12], wm[13], wm[14]);
            items.push(rItem);
          }
          if (car.caliperRenderItems && car.knuckleNodes) {
            const km = car.knuckleNodes[wIdx].worldMatrix;
            const cItem = car.caliperRenderItems[wIdx];
            vec3.set(cItem.boundingCenter, km[12], km[13], km[14]);
            items.push(cItem);
          }
          if (car.suspensionArmRenderItems && car.suspensionArmNodes) {
            const am = car.suspensionArmNodes[wIdx].worldMatrix;
            const aItem = car.suspensionArmRenderItems[wIdx];
            vec3.set(aItem.boundingCenter, am[12], am[13], am[14]);
            items.push(aItem);
          }
        }
        if (car.glassRenderItem) {
          vec3.copy(car.glassRenderItem.boundingCenter, interpPos);
          items.push(car.glassRenderItem);
        }
      };

      const camRig = world.getComponent(id, CameraRigComponent);
      if (camRig) {
        camRig.controller.update(this.camera, car.vehicle, interpPos, ctx.dt);
        if (camRig.controller.mode === 'cockpit') {
          // Render cockpit dash attached to vehicle cabin instead of exterior car shell
          mat4.fromPositionQuatScale(
            car.cockpitRenderItem.worldMatrix,
            {
              x: interpPos.x,
              y: interpPos.y + 0.72 + car.vehicle.config.halfHeight * 0.4,
              z: interpPos.z,
            },
            interpRot,
            { x: 1, y: 1, z: 1 },
          );
          vec3.copy(car.cockpitRenderItem.boundingCenter, interpPos);
          items.push(car.cockpitRenderItem);
          // Unseen from inside, but the car still throws its shadow on the road.
          car.bodyRenderItem.shadowOnly = true;
          vec3.copy(car.bodyRenderItem.boundingCenter, interpPos);
          items.push(car.bodyRenderItem);
          if (car.kitRenderItems) {
            for (let k = 0; k < KIT_KEYS.length; k++) {
              const key = KIT_KEYS[k];
              if (car.vehicle.detachedParts[key]) continue;
              const kItem = car.kitRenderItems[key];
              kItem.shadowOnly = true;
              vec3.copy(kItem.boundingCenter, interpPos);
              items.push(kItem);
            }
          }
        } else {
          car.bodyRenderItem.shadowOnly = false;
          vec3.copy(car.bodyRenderItem.boundingCenter, interpPos);
          items.push(car.bodyRenderItem);
          pushExteriorAssemblies();
        }
      } else {
        car.bodyRenderItem.shadowOnly = false;
        vec3.copy(car.bodyRenderItem.boundingCenter, interpPos);
        items.push(car.bodyRenderItem);
        pushExteriorAssemblies();
      }

      if (car.arrowVisible) {
        items.push(car.arrowRenderItem);
      }
    }
    this.renderer.brakingIntensity = brakeGlow;

    const remotes = world.query(RemoteVehicleComponent, TransformComponent);
    for (let i = 0; i < remotes.length; i++) {
      const id = remotes[i];
      const remote = world.requireComponent(id, RemoteVehicleComponent);
      if (!remote.ghost && (remote.outOfBubble || remote.ghostAlpha <= 0.03)) continue;
      const tf = world.requireComponent(id, TransformComponent);

      vec3.lerp(interpPos, tf.prevPosition, tf.position, ctx.alpha);
      quat.slerp(interpRot, tf.prevRotation, tf.rotation, ctx.alpha);
      vec3.copy(tf.node.position, interpPos);
      quat.copy(tf.node.rotation, interpRot);

      for (let wIdx = 0; wIdx < 4; wIdx++) {
        const wNode = remote.wheelNodes[wIdx];
        const steer = wIdx < 2 ? remote.steerRad : 0;
        quat.fromEulerYXZ(steerQ, steer, 0, 0);
        if (wIdx === 0 || wIdx === 2) {
          quat.fromEulerYXZ(flipQ, Math.PI, 0, 0);
          quat.multiply(steeredFlip, steerQ, flipQ);
          quat.fromAxisAngle(spinQ, AXIS_X, -remote.wheelSpinAngle);
          quat.multiply(wNode.rotation, steeredFlip, spinQ);
        } else {
          quat.fromAxisAngle(spinQ, AXIS_X, remote.wheelSpinAngle);
          quat.multiply(wNode.rotation, steerQ, spinQ);
        }
      }

      tf.node.updateWorldMatrix();
      const alpha = remote.ghost ? 0.5 : clamp(remote.ghostAlpha, 0, 1);
      const castShadow = !remote.ghost && alpha >= 0.95;
      const remoteBrake = remote.wrecked ? 0 : clamp(remote.brake, 0, 1);
      const remoteHeadlights = remote.wrecked
        ? -1
        : remote.headlightsKnown
        ? remote.headlightsOn
          ? 1
          : 0
        : this.renderer.environment.carLights > 0.01
          ? 1
          : 0;
      for (let r = 0; r < remote.renderItems.length; r++) {
        if (r - 1 === remote.lostWheel) continue;
        const rItem = remote.renderItems[r];
        rItem.tint[3] = alpha;
        rItem.castShadow = castShadow;
        rItem.braking = remoteBrake;
        rItem.headlightsOn = remoteHeadlights;
        rItem.beacon = remote.beaconOn ? beaconState(ctx.elapsedTime, CAR_LAMPS.beacon) : 0;
        vec3.copy(rItem.boundingCenter, interpPos);
        items.push(rItem);
      }
    }

    // --- Stage 4: Cull, Select LODs & Render ---
    this.collectLights(world, ctx.elapsedTime, players.length > 0);
    this.renderer.renderFrame(this.camera, items, batches);

    if (this.mirrorEnabled && players.length > 0) {
      const car = world.requireComponent(players[0], PlayerVehicleComponent).vehicle;
      this.drawRearViewMirror(items, batches, car.config.halfLength);
    }
    this.renderer.present();
  }

  /** The light one half of a flashing roof bar throws on the street. */
  private offerBeacon(m: Mat4, elapsedTime: number): void {
    const { heightM, asideM, reachM, power } = CAR_LAMPS.beacon;
    const red = beaconState(elapsedTime, CAR_LAMPS.beacon) === 1;
    const x = red ? -asideM : asideM;
    const [r, g, b] = red ? BEACON_RED : BEACON_BLUE;
    this.renderer.lights.offer(
      m[0] * x + m[4] * heightM + m[12],
      m[1] * x + m[5] * heightM + m[13],
      m[2] * x + m[6] * heightM + m[14],
      reachM, r * power, g * power, b * power,
    );
  }

  /**
   * The night's lights for this frame (roadmap 4.2): the player's headlights
   * always, then the nearest street lamps, other cars' headlights and police
   * beacons, as many as the quality allows.
   */
  private collectLights(world: ECSWorld, elapsedTime: number, hasPlayer: boolean): void {
    const r = this.renderer;
    const env = r.environment;
    const lights = r.lights;
    const cam = this.camera.position;
    lights.begin(cam.x, cam.y, cam.z);

    if (hasPlayer && r.headlightPower > 0.01) {
      const p = r.headlightPos;
      const d = r.headlightDir;
      const k = r.headlightPower * 2.1;
      lights.reserve(p[0], p[1], p[2], 56, 1.0 * k, 0.94 * k, 0.75 * k, d[0], d[1] - 0.1, d[2], 0.76);
    }

    // Police beacons flash red and blue in a chase or at a roadblock, day or night.
    const police = world.query(PoliceBrainComponent, RenderableComponent);
    for (let i = 0; i < police.length; i++) {
      const id = police[i];
      if (world.getComponent(id, ActiveComponent)?.active === false) continue;
      if (!beaconFlashes(world.requireComponent(id, PoliceBrainComponent))) continue;
      this.offerBeacon(world.requireComponent(id, RenderableComponent).items[0].worldMatrix, elapsedTime);
    }

    const carK = env.carLights;
    if (carK > 0.01) {
      // The helicopter's searchlight, on whom it follows or round where it looks for them.
      for (const id of world.query(HelicopterComponent, ActiveComponent)) {
        const h = world.requireComponent(id, HelicopterComponent);
        if (!world.requireComponent(id, ActiveComponent).active || (h.phase !== 'over' && h.phase !== 'searching')) continue;
        const { reachM, cone, power } = POLICE_TUNING.helicopter.light;
        const k = power * carK;
        const [dx, dy, dz] = [h.aimX - h.x, h.aimY - h.y, h.aimZ - h.z];
        const far = Math.hypot(dx, dy, dz) || 1;
        lights.reserve(h.x, h.y - 1, h.z, reachM, k, k, k * 1.05, dx / far, dy / far, dz / far, cone);
      }
      // Other cars' headlights: a spot ahead of each body (render items face -z).
      const cars = world.query(KinematicBodyComponent, RenderableComponent);
      for (let i = 0; i < cars.length; i++) {
        const id = cars[i];
        const kin = world.requireComponent(id, KinematicBodyComponent);
        if (!kin.vehicle || world.getComponent(id, ActiveComponent)?.active === false) continue;
        if (world.getComponent(id, PoliceBrainComponent)?.wrecked) continue;
        const m = world.requireComponent(id, RenderableComponent).items[0].worldMatrix;
        const fx = -m[8];
        const fz = -m[10];
        const reach = kin.vehicle.config.halfLength + 1.2;
        lights.offer(m[12] + fx * reach, m[13] + 0.7, m[14] + fz * reach, 30, 0.95 * carK, 0.88 * carK, 0.7 * carK, fx, -0.12, fz, 0.78);
      }
    }
    const remotes = world.query(RemoteVehicleComponent);
    for (let i = 0; i < remotes.length; i++) {
      const remote = world.requireComponent(remotes[i], RemoteVehicleComponent);
      if (remote.ghost || remote.wrecked || remote.outOfBubble || remote.ghostAlpha <= 0.03) continue;
      if (remote.beaconOn) this.offerBeacon(remote.bodyNode.worldMatrix, elapsedTime);
      const remoteK = remote.headlightsKnown ? (remote.headlightsOn ? Math.max(carK, 0.75) : 0) : carK;
      if (remoteK <= 0.01) continue;
      const m = remote.bodyNode.worldMatrix;
      lights.offer(m[12] - m[8] * 2.6, m[13] + 0.5, m[14] - m[10] * 2.6, 30, 0.95 * remoteK, 0.88 * remoteK, 0.7 * remoteK, -m[8], -0.12, -m[10], 0.78);
    }

    const lampK = env.streetLights;
    if (lampK > 0.01) {
      const lamps = this.city.streetLamps;
      const k = lampK * 1.35;
      for (let i = 0; i < lamps.length; i++) {
        const l = lamps[i];
        lights.offer(l.headX, l.headY - 0.2, l.headZ, 24, 1.0 * k, 0.8 * k, 0.52 * k, 0, -1, 0, 0.2);
      }
    }
  }

  public mirrorEnabled = true;
  private readonly mirrorCamera = (() => {
    const cam = new Camera();
    cam.mirrored = true;
    cam.fovDeg = 50;
    cam.near = 0.5;
    cam.far = 240;
    return cam;
  })();

  private drawRearViewMirror(
    items: readonly RenderItem[],
    batches: readonly InstancedMeshBatch[],
    halfLength: number,
  ): void {
    // The HUD says where the glass is, and leaves it out where it has no room for one.
    const r = mirrorView.glass;
    if (!r) return;
    const { mirrorPos: interpPos, mirrorFwd: fwd } = this.scratch;
    const cam = this.mirrorCamera;
    // Just behind the rear bumper at roof height, looking back along the road.
    const fx = fwd.x;
    const fz = fwd.z;
    const len = Math.hypot(fx, fz) || 1;
    const bx = fx / len;
    const bz = fz / len;
    vec3.set(cam.position, interpPos.x - bx * (halfLength + 0.4), interpPos.y + 1.35, interpPos.z - bz * (halfLength + 0.4));
    vec3.set(cam.target, cam.position.x - bx * 30, interpPos.y + 0.9, cam.position.z - bz * 30);
    const canvas = this.renderer.gl.canvas as HTMLCanvasElement;
    cam.aspect = (r.w * canvas.width) / Math.max(1, r.h * canvas.height);
    cam.updateMatrices();
    this.renderer.renderInset(cam, items, batches, r, true);
  }
}
