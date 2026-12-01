import { ECSWorld, EntityId, PeerVehicleSnapshot, RoomPeerInfo, System, SystemContext } from '@metro/shared';
import { GameInputController } from '../engine/input';
import { clamp, mat4, quat, vec3 } from '../engine/math';
import { ParticleSystem } from '../engine/particles';
import { stepDynamicProps } from '../engine/physics';
import { GPUMesh, RenderItem, WebGL2Renderer } from '../engine/renderer';
import { Camera, TransformNode } from '../engine/scene';
import { RealtimeClient } from '../network/RealtimeClient';
import {
  CameraRigComponent,
  CityComponent,
  MissionBeaconComponent,
  PedestrianAgentComponent,
  PlayerVehicleComponent,
  PoliceAgentComponent,
  RemoteVehicleComponent,
  RivalAgentComponent,
  TrafficAgentComponent,
  TransformComponent,
  VehicleInputComponent,
} from './components';

export class InputSystem extends System {
  public readonly name = 'InputSystem';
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
    },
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

    const drive = this.controller.getDriveInputs();
    const entities = world.query(VehicleInputComponent);
    for (let i = 0; i < entities.length; i++) {
      const comp = world.requireComponent(entities[i], VehicleInputComponent);
      comp.inputs = drive;
    }
  }
}

export class VehiclePhysicsSystem extends System {
  public readonly name = 'VehiclePhysicsSystem';

  public update(world: ECSWorld, ctx: SystemContext): void {
    const cityEntities = world.query(CityComponent);
    if (cityEntities.length === 0) return;
    const { city } = world.requireComponent(cityEntities[0], CityComponent);

    city.updateDynamicWorld(ctx.elapsedTime);

    const carEntities = world.query(PlayerVehicleComponent, VehicleInputComponent, TransformComponent);
    for (let i = 0; i < carEntities.length; i++) {
      const id = carEntities[i];
      const car = world.requireComponent(id, PlayerVehicleComponent);
      const input = world.requireComponent(id, VehicleInputComponent);
      const tf = world.requireComponent(id, TransformComponent);

      car.vehicle.step(
        input.inputs,
        city.spatialGrid,
        city.props,
        city.halfExtent,
        ctx.dt,
        city.getSurfaceAt,
      );

      vec3.copy(tf.prevPosition, car.vehicle.prevPosition);
      vec3.copy(tf.position, car.vehicle.position);
      quat.copy(tf.prevRotation, car.vehicle.prevRotation);
      quat.copy(tf.rotation, car.vehicle.rotation);
    }
  }
}

export class PropSimulationSystem extends System {
  public readonly name = 'PropSimulationSystem';

  public update(world: ECSWorld, ctx: SystemContext): void {
    const cityEntities = world.query(CityComponent);
    for (let i = 0; i < cityEntities.length; i++) {
      const { city } = world.requireComponent(cityEntities[i], CityComponent);
      stepDynamicProps(city.props, city.halfExtent, ctx.dt);
    }
  }
}

export class MissionSystem extends System {
  public readonly name = 'MissionSystem';
  private readonly forwardTmp = vec3.create();

  public update(world: ECSWorld, ctx: SystemContext): void {
    const players = world.query(PlayerVehicleComponent);
    const beacons = world.query(MissionBeaconComponent);
    if (players.length === 0 || beacons.length === 0) return;

    const pComp = world.requireComponent(players[0], PlayerVehicleComponent);
    const { vehicle } = pComp;
    const beacon = world.requireComponent(beacons[0], MissionBeaconComponent);

    quat.getForward(this.forwardTmp, vehicle.rotation);
    const input = world.getComponent(players[0], VehicleInputComponent);
    const playerStarted =
      (input !== undefined && input.inputs.throttle > 0.05) || Math.abs(vehicle.forwardSpeedMs) > 1.5;
    beacon.manager.step(vehicle.position, this.forwardTmp, vehicle.propsSmashed, ctx.dt, playerStarted);

    const hud = beacon.manager.getHudState(vehicle.position, this.forwardTmp);
    if (hud.targetPosition && (hud.status === 'active' || hud.status === 'idle')) {
      beacon.visible = true;
      const bob = Math.sin(ctx.elapsedTime * 4) * 0.7;
      vec3.set(beacon.beaconNode.position, hud.targetPosition.x, 7.5 + bob, hud.targetPosition.z);
      quat.fromEulerYXZ(beacon.beaconNode.rotation, ctx.elapsedTime * 1.8, 0, 0);
      mat4.fromPositionQuatScale(
        beacon.beaconItem.worldMatrix,
        beacon.beaconNode.position,
        beacon.beaconNode.rotation,
        { x: 1, y: 1, z: 1 },
      );
      vec3.copy(beacon.beaconItem.boundingCenter, beacon.beaconNode.position);

      // Update floating 3D arrow above player roof pointing toward checkpoint
      pComp.arrowVisible = true;
      const targetYaw = Math.atan2(
        vehicle.position.x - hud.targetPosition.x,
        vehicle.position.z - hud.targetPosition.z,
      );
      vec3.set(
        pComp.arrowNode.position,
        vehicle.position.x,
        vehicle.position.y + vehicle.config.halfHeight * 2.4 + 1.2 + Math.sin(ctx.elapsedTime * 5) * 0.12,
        vehicle.position.z,
      );
      quat.fromEulerYXZ(pComp.arrowNode.rotation, targetYaw, 0, 0);
      mat4.fromPositionQuatScale(
        pComp.arrowRenderItem.worldMatrix,
        pComp.arrowNode.position,
        pComp.arrowNode.rotation,
        { x: 1, y: 1, z: 1 },
      );
      vec3.copy(pComp.arrowRenderItem.boundingCenter, pComp.arrowNode.position);
    } else {
      beacon.visible = false;
      pComp.arrowVisible = false;
    }
  }
}

export class NetworkSyncSystem extends System {
  public readonly name = 'NetworkSyncSystem';
  private readonly realtime: RealtimeClient;
  private readonly remoteBodyMesh: GPUMesh;
  private readonly remoteWheelMesh: GPUMesh;
  private readonly whiteTexture: WebGLTexture;
  private readonly peerEntityMap = new Map<string, EntityId>();

  private seq = 0;
  private sendTimer = 0;
  private readonly sendInterval = 1 / 20;
  private worldRef: ECSWorld | null = null;

  constructor(
    realtime: RealtimeClient,
    remoteBodyMesh: GPUMesh,
    remoteWheelMesh: GPUMesh,
    whiteTexture: WebGLTexture,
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

    const tint: [number, number, number, number] = [
      clamp(peer.color[0] * 1.05, 0.2, 1),
      clamp(peer.color[1] * 1.05, 0.2, 1),
      clamp(peer.color[2] * 1.05, 0.2, 1),
      1,
    ];

    const renderItems: RenderItem[] = [
      {
        mesh: this.remoteBodyMesh,
        texture: this.whiteTexture,
        worldMatrix: bodyNode.worldMatrix,
        tint,
        // Own vector: the render pass writes into it, so it must never alias tf.position.
        boundingCenter: vec3.clone(tf.position),
        boundingScale: 2.8,
        reflectStrength: 0.35,
      },
    ];
    for (let i = 0; i < 4; i++) {
      renderItems.push({
        mesh: this.remoteWheelMesh,
        texture: this.whiteTexture,
        worldMatrix: wheelNodes[i].worldMatrix,
        tint: [1, 1, 1, 1],
        boundingCenter: vec3.clone(tf.position),
        boundingScale: 2.2,
      });
    }

    world
      .addComponent(eid, TransformComponent, tf)
      .addComponent(
        eid,
        RemoteVehicleComponent,
        new RemoteVehicleComponent(peer.peerId, peer.name, peer.color, bodyNode, wheelNodes, renderItems),
      );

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

    vec3.set(remote.targetPosition, snap.position.x, snap.position.y, snap.position.z);
    remote.targetRotation.x = snap.rotation.x;
    remote.targetRotation.y = snap.rotation.y;
    remote.targetRotation.z = snap.rotation.z;
    remote.targetRotation.w = snap.rotation.w;
    vec3.set(remote.velocity, snap.velocity.x, snap.velocity.y, snap.velocity.z);
    remote.speedKmh = snap.speedKmh;
    remote.isDrifting = snap.isDrifting;
    remote.transport = snap.transport;
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    this.sendTimer += ctx.dt;
    if (this.sendTimer >= this.sendInterval) {
      this.sendTimer = 0;
      const players = world.query(PlayerVehicleComponent);
      if (players.length > 0) {
        const { vehicle } = world.requireComponent(players[0], PlayerVehicleComponent);
        const status = this.realtime.getStatus();
        this.realtime.broadcastTelemetry({
          name: status.callsign,
          color: [0.92, 0.22, 0.14],
          position: { x: vehicle.position.x, y: vehicle.position.y, z: vehicle.position.z },
          rotation: {
            x: vehicle.rotation.x,
            y: vehicle.rotation.y,
            z: vehicle.rotation.z,
            w: vehicle.rotation.w,
          },
          velocity: { x: vehicle.velocity.x, y: vehicle.velocity.y, z: vehicle.velocity.z },
          speedKmh: Math.round(Math.abs(vehicle.forwardSpeedMs) * 3.6),
          isDrifting: vehicle.isDrifting,
          propsSmashed: vehicle.propsSmashed,
          seq: ++this.seq,
          timestamp: Date.now(),
        });
      }
    }

    const remotes = world.query(RemoteVehicleComponent, TransformComponent);
    for (let i = 0; i < remotes.length; i++) {
      const id = remotes[i];
      const remote = world.requireComponent(id, RemoteVehicleComponent);
      const tf = world.requireComponent(id, TransformComponent);

      vec3.copy(tf.prevPosition, tf.position);
      quat.copy(tf.prevRotation, tf.rotation);

      remote.targetPosition.x += remote.velocity.x * ctx.dt * 0.65;
      remote.targetPosition.y += remote.velocity.y * ctx.dt * 0.2;
      remote.targetPosition.z += remote.velocity.z * ctx.dt * 0.65;

      vec3.damp(tf.position, tf.position, remote.targetPosition, 16, ctx.dt);
      quat.slerp(tf.rotation, tf.rotation, remote.targetRotation, 1 - Math.exp(-16 * ctx.dt));

      remote.wheelSpinAngle -= (remote.speedKmh / 3.6 / 0.36) * ctx.dt;
    }
  }
}

export class WebGLRenderSystem extends System {
  public readonly name = 'WebGLRenderSystem';
  private readonly renderer: WebGL2Renderer;
  private readonly camera: Camera;
  private readonly particles: ParticleSystem;

  constructor(renderer: WebGL2Renderer, camera: Camera, particles: ParticleSystem) {
    super();
    this.renderer = renderer;
    this.camera = camera;
    this.particles = particles;
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const items: RenderItem[] = [];
    const batches = [this.particles.batch];

    const cityEntities = world.query(CityComponent);
    for (let i = 0; i < cityEntities.length; i++) {
      const { city } = world.requireComponent(cityEntities[i], CityComponent);
      city.updatePropInstances(ctx.alpha);
      items.push(...city.staticRenderItems);
      if (city.circuitActive) {
        items.push(...city.circuitRenderItems);
      }
      batches.push(city.crateBatch, city.barrelBatch, city.poleBatch, city.hydrantBatch);
    }

    const beacons = world.query(MissionBeaconComponent);
    for (let i = 0; i < beacons.length; i++) {
      const b = world.requireComponent(beacons[i], MissionBeaconComponent);
      if (b.visible) {
        items.push(b.beaconItem);
      }
    }

    // Traffic, Police, Rivals, Pedestrians
    const traffic = world.query(TrafficAgentComponent);
    for (let i = 0; i < traffic.length; i++) {
      const t = world.requireComponent(traffic[i], TrafficAgentComponent);
      if (t.active) {
        items.push(t.renderItem, t.shadowItem);
      }
    }

    const police = world.query(PoliceAgentComponent);
    for (let i = 0; i < police.length; i++) {
      const p = world.requireComponent(police[i], PoliceAgentComponent);
      if (p.active) {
        items.push(p.renderItem, p.shadowItem);
      }
    }

    const rivals = world.query(RivalAgentComponent);
    for (let i = 0; i < rivals.length; i++) {
      const r = world.requireComponent(rivals[i], RivalAgentComponent);
      if (r.active) {
        items.push(r.renderItem, r.shadowItem);
      }
    }

    const peds = world.query(PedestrianAgentComponent);
    for (let i = 0; i < peds.length; i++) {
      const ped = world.requireComponent(peds[i], PedestrianAgentComponent);
      items.push(ped.renderItem);
    }

    const players = world.query(PlayerVehicleComponent, TransformComponent);
    const interpPos = vec3.create();
    const interpRot = quat.identity();
    const steerQ = quat.identity();
    const spinQ = quat.identity();

    for (let i = 0; i < players.length; i++) {
      const id = players[i];
      const car = world.requireComponent(id, PlayerVehicleComponent);
      const tf = world.requireComponent(id, TransformComponent);

      vec3.lerp(interpPos, tf.prevPosition, tf.position, ctx.alpha);
      quat.slerp(interpRot, tf.prevRotation, tf.rotation, ctx.alpha);

      vec3.copy(tf.node.position, interpPos);
      quat.copy(tf.node.rotation, interpRot);

      // Visual deformation squash/scorch tint based on health
      const dmgRatio = 1 - car.vehicle.health / car.vehicle.maxHealth;
      const squashZ = 1 - (car.vehicle.deformLevels[0] + car.vehicle.deformLevels[1]) * 0.08;
      const squashX = 1 - (car.vehicle.deformLevels[2] + car.vehicle.deformLevels[3]) * 0.07;
      vec3.set(car.bodyNode.scale, squashX, 1, squashZ);
      quat.fromEulerYXZ(car.bodyNode.rotation, 0, car.vehicle.visualPitch, car.vehicle.visualRoll);

      const tintShade = 1 - dmgRatio * 0.35;
      car.bodyRenderItem.tint = [tintShade, tintShade * (1 - dmgRatio * 0.12), tintShade * (1 - dmgRatio * 0.15), 1];

      for (let wIdx = 0; wIdx < 4; wIdx++) {
        const w = car.vehicle.wheels[wIdx];
        const wNode = car.wheelNodes[wIdx];
        vec3.set(wNode.position, w.localOffset.x, w.visualYOffset, w.localOffset.z);
        quat.fromEulerYXZ(steerQ, w.steerAngle, 0, 0);
        if (w.localOffset.x < 0) {
          const flipQ = quat.identity();
          quat.fromEulerYXZ(flipQ, Math.PI, 0, 0);
          const steeredFlip = quat.identity();
          quat.multiply(steeredFlip, steerQ, flipQ);
          quat.fromAxisAngle(spinQ, { x: 1, y: 0, z: 0 }, -w.spinAngle);
          quat.multiply(wNode.rotation, steeredFlip, spinQ);
        } else {
          quat.fromAxisAngle(spinQ, { x: 1, y: 0, z: 0 }, w.spinAngle);
          quat.multiply(wNode.rotation, steerQ, spinQ);
        }
      }

      tf.node.updateWorldMatrix();

      // Update headlight uniform pos/dir from player forward
      const fwd = vec3.create();
      quat.getForward(fwd, interpRot);
      this.renderer.headlightPos = [
        interpPos.x + fwd.x * 1.8,
        interpPos.y + 0.7,
        interpPos.z + fwd.z * 1.8,
      ];
      this.renderer.headlightDir = [fwd.x, fwd.y - 0.06, fwd.z];

      // Ground projected shadow blob
      const flatQ = quat.identity();
      const yaw = Math.atan2(-fwd.x, -fwd.z);
      quat.fromEulerYXZ(flatQ, yaw, 0, 0);
      mat4.fromPositionQuatScale(
        car.shadowRenderItem.worldMatrix,
        { x: interpPos.x, y: 0.048, z: interpPos.z },
        flatQ,
        {
          x: car.vehicle.config.halfWidth * 2.3,
          y: 1,
          z: car.vehicle.config.halfLength * 2.15,
        },
      );
      vec3.set(car.shadowRenderItem.boundingCenter, interpPos.x, 0.05, interpPos.z);
      items.push(car.shadowRenderItem);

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
        } else {
          vec3.copy(car.bodyRenderItem.boundingCenter, interpPos);
          items.push(car.bodyRenderItem);
          for (let wIdx = 0; wIdx < 4; wIdx++) {
            const wm = car.wheelNodes[wIdx].worldMatrix;
            vec3.set(car.wheelRenderItems[wIdx].boundingCenter, wm[12], wm[13], wm[14]);
            items.push(car.wheelRenderItems[wIdx]);
          }
        }
      } else {
        vec3.copy(car.bodyRenderItem.boundingCenter, interpPos);
        items.push(car.bodyRenderItem);
        for (let wIdx = 0; wIdx < 4; wIdx++) {
          const wm = car.wheelNodes[wIdx].worldMatrix;
          vec3.set(car.wheelRenderItems[wIdx].boundingCenter, wm[12], wm[13], wm[14]);
          items.push(car.wheelRenderItems[wIdx]);
        }
      }

      if (car.arrowVisible) {
        items.push(car.arrowRenderItem);
      }
    }

    const remotes = world.query(RemoteVehicleComponent, TransformComponent);
    for (let i = 0; i < remotes.length; i++) {
      const id = remotes[i];
      const remote = world.requireComponent(id, RemoteVehicleComponent);
      const tf = world.requireComponent(id, TransformComponent);

      vec3.lerp(interpPos, tf.prevPosition, tf.position, ctx.alpha);
      quat.slerp(interpRot, tf.prevRotation, tf.rotation, ctx.alpha);
      vec3.copy(tf.node.position, interpPos);
      quat.copy(tf.node.rotation, interpRot);

      for (let wIdx = 0; wIdx < 4; wIdx++) {
        const wNode = remote.wheelNodes[wIdx];
        if (wIdx === 0 || wIdx === 2) {
          const flipQ = quat.identity();
          quat.fromEulerYXZ(flipQ, Math.PI, 0, 0);
          quat.fromAxisAngle(spinQ, { x: 1, y: 0, z: 0 }, -remote.wheelSpinAngle);
          quat.multiply(wNode.rotation, flipQ, spinQ);
        } else {
          quat.fromAxisAngle(wNode.rotation, { x: 1, y: 0, z: 0 }, remote.wheelSpinAngle);
        }
      }

      tf.node.updateWorldMatrix();
      for (let r = 0; r < remote.renderItems.length; r++) {
        vec3.copy(remote.renderItems[r].boundingCenter, interpPos);
        items.push(remote.renderItems[r]);
      }
    }

    this.renderer.renderFrame(this.camera, items, batches);
  }
}
