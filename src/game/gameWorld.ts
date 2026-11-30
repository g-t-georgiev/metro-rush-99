import { ECSWorld, RunRecordDTO } from '@metro/shared';
import {
  HttpRemoteStorageAdapter,
  IndexedDBAdapter,
  MemoryAdapter,
  StorageController,
  StorageDriverType,
} from '@metro/storage';
import {
  CameraRigComponent,
  CityComponent,
  MissionBeaconComponent,
  PlayerVehicleComponent,
  RemoteVehicleComponent,
  TransformComponent,
  VehicleInputComponent,
} from '../ecs/components';
import {
  InputSystem,
  MissionSystem,
  NetworkSyncSystem,
  PropSimulationSystem,
  VehiclePhysicsSystem,
  WebGLRenderSystem,
} from '../ecs/systems';
import { GameInputController } from '../engine/input';
import { clamp, mat4, quat, vec3 } from '../engine/math';
import { createArcadeCarBodyMesh, createCylinderMesh, createWheelMesh } from '../engine/mesh';
import { RaycastVehicle } from '../engine/physics';
import { GPUMesh, RenderItem, WebGL2Renderer } from '../engine/renderer';
import { Camera, TransformNode } from '../engine/scene';
import { createProceduralTextures, ProceduralTextureSet } from '../engine/textures';
import { FixedTimestepLoop } from '../engine/time';
import { RealtimeClient } from '../network/RealtimeClient';
import { CameraMode, ChaseCameraController } from './chaseCamera';
import { CityMapLayout, CityWorld, createMidtownCity } from './cityBuilder';
import { MissionHudState, MissionManager } from './missions';

export interface MinimapPeerPose {
  peerId: string;
  name: string;
  x: number;
  z: number;
}

export interface TelemetrySnapshot {
  speedKmh: number;
  speedMph: number;
  rpmNorm: number;
  gear: string;
  isDrifting: boolean;
  airborne: boolean;
  propsSmashed: number;
  totalProps: number;
  topSpeedKmh: number;
  cameraMode: CameraMode;
  retroMode: boolean;
  fogEnabled: boolean;
  fps: number;
  drawCalls: number;
  ecsEntityCount: number;
  drawbridgeOpenRatio: number;
  playerX: number;
  playerZ: number;
  playerHeadingRad: number;
  remotePeers: MinimapPeerPose[];
  mission: MissionHudState;
}

export class GameWorld {
  public readonly ecs = new ECSWorld();
  public readonly renderer: WebGL2Renderer;
  public readonly input: GameInputController;
  public readonly camera: Camera;
  public readonly chaseCam: ChaseCameraController;
  public readonly vehicle: RaycastVehicle;
  public readonly city: CityWorld;
  public readonly missions: MissionManager;
  public readonly realtime: RealtimeClient;
  public readonly storage: StorageController;

  private readonly textures: ProceduralTextureSet;
  private readonly loop: FixedTimestepLoop;
  private readonly carBodyMesh: GPUMesh;
  private readonly remoteBodyMesh: GPUMesh;
  private readonly wheelMesh: GPUMesh;
  private readonly beaconMesh: GPUMesh;

  private readonly onTelemetry: (t: TelemetrySnapshot) => void;
  private hudEmitAccum = 0;
  private elapsedTime = 0;
  private sessionStartMs = Date.now();
  private topSpeedKmh = 0;
  private lastFps = 60;

  public retroMode = false;
  public fogEnabled = true;

  constructor(canvas: HTMLCanvasElement, onTelemetry: (t: TelemetrySnapshot) => void) {
    this.onTelemetry = onTelemetry;
    this.renderer = new WebGL2Renderer(canvas);
    this.renderer.fog.color = [0.56, 0.75, 0.94];
    this.renderer.fog.near = 90;
    this.renderer.fog.far = 310;

    this.textures = createProceduralTextures(this.renderer.gl);

    this.input = new GameInputController();
    this.camera = new Camera();
    this.camera.far = 420;
    this.chaseCam = new ChaseCameraController();
    this.city = createMidtownCity(this.renderer, this.textures);
    this.missions = new MissionManager();
    const initialMission = this.missions.getCurrentMission();

    this.vehicle = new RaycastVehicle(
      initialMission.spawn.x,
      initialMission.spawn.y,
      initialMission.spawn.z,
      initialMission.spawn.yawRad,
    );
    this.realtime = new RealtimeClient();

    this.storage = new StorageController()
      .registerAdapter(new IndexedDBAdapter('metro_rush_99_db', 1))
      .registerAdapter(new HttpRemoteStorageAdapter('/api/storage'))
      .registerAdapter(new MemoryAdapter());

    this.carBodyMesh = this.renderer.uploadMesh(createArcadeCarBodyMesh([0.92, 0.22, 0.14]));
    this.remoteBodyMesh = this.renderer.uploadMesh(createArcadeCarBodyMesh([1, 1, 1]));
    this.wheelMesh = this.renderer.uploadMesh(createWheelMesh(this.vehicle.config.wheelRadius, 0.3));
    this.beaconMesh = this.renderer.uploadMesh(
      createCylinderMesh(2.4, 0.2, 13.0, 6, [1.0, 0.78, 0.12], [1.0, 0.95, 0.45]),
    );

    // City ECS Entity
    const cityEntity = this.ecs.createEntity();
    this.ecs.addComponent(cityEntity, CityComponent, new CityComponent(this.city));

    // Mission Beacon ECS Entity
    const missionEntity = this.ecs.createEntity();
    const beaconItem: RenderItem = {
      mesh: this.beaconMesh,
      texture: this.textures.white,
      worldMatrix: mat4.create(),
      tint: [1, 0.85, 0.2, 1],
      boundingCenter: vec3.create(),
      boundingScale: 1.5,
    };
    this.ecs.addComponent(
      missionEntity,
      MissionBeaconComponent,
      new MissionBeaconComponent(this.missions, beaconItem),
    );

    // Auto-save completed mission runs to StorageController
    this.missions.onMissionCompleted = (mission, elapsedSec, smashed) => {
      void this.storage.saveRunRecord({
        id: `mission_${mission.id}_${Date.now()}`,
        playerName: `${this.realtime.getStatus().callsign} (${mission.title})`,
        roomId: this.realtime.getStatus().roomId,
        topSpeedKmh: this.topSpeedKmh,
        propsSmashed: smashed,
        durationSec: Math.max(1, Math.round(elapsedSec)),
        createdAt: Date.now(),
      });
    };

    // Player Vehicle ECS Entity
    const playerEntity = this.ecs.createEntity();
    const playerTf = new TransformComponent();
    vec3.copy(playerTf.position, this.vehicle.position);
    vec3.copy(playerTf.prevPosition, this.vehicle.position);

    const bodyNode = new TransformNode();
    playerTf.node.addChild(bodyNode);

    const wheelNodes: [TransformNode, TransformNode, TransformNode, TransformNode] = [
      new TransformNode(),
      new TransformNode(),
      new TransformNode(),
      new TransformNode(),
    ];
    for (let i = 0; i < 4; i++) {
      playerTf.node.addChild(wheelNodes[i]);
    }

    const bodyRenderItem: RenderItem = {
      mesh: this.carBodyMesh,
      texture: this.textures.white,
      worldMatrix: bodyNode.worldMatrix,
      tint: [1, 1, 1, 1],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 2.8,
    };

    const wheelRenderItems = wheelNodes.map((wNode): RenderItem => ({
      mesh: this.wheelMesh,
      texture: this.textures.white,
      worldMatrix: wNode.worldMatrix,
      tint: [1, 1, 1, 1],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 1.5,
    })) as [RenderItem, RenderItem, RenderItem, RenderItem];

    this.ecs
      .addComponent(playerEntity, TransformComponent, playerTf)
      .addComponent(playerEntity, VehicleInputComponent, new VehicleInputComponent())
      .addComponent(
        playerEntity,
        PlayerVehicleComponent,
        new PlayerVehicleComponent(this.vehicle, bodyNode, wheelNodes, bodyRenderItem, wheelRenderItems),
      )
      .addComponent(playerEntity, CameraRigComponent, new CameraRigComponent(this.chaseCam));

    this.ecs
      .addFixedSystem(
        new InputSystem(this.input, {
          onResetVehicle: () => this.resetVehicle(),
          onResetProps: () => this.resetArenaProps(),
          onCycleCamera: () => this.cycleCamera(),
          onToggleRetro: () => this.toggleRetroMode(),
          onToggleFog: () => this.toggleFog(),
          onNextMission: () => this.cycleMission(),
        }),
      )
      .addFixedSystem(new VehiclePhysicsSystem())
      .addFixedSystem(new PropSimulationSystem())
      .addFixedSystem(new MissionSystem())
      .addFixedSystem(
        new NetworkSyncSystem(
          this.realtime,
          this.remoteBodyMesh,
          this.wheelMesh,
          this.textures.white,
        ),
      )
      .addRenderSystem(new WebGLRenderSystem(this.renderer, this.camera));

    this.chaseCam.snapToVehicle(this.camera, this.vehicle);
    this.loop = new FixedTimestepLoop(this.fixedUpdate, this.render);
  }

  public getMapLayout(): CityMapLayout {
    return this.city.mapLayout;
  }

  public start(): void {
    this.input.attach();
    this.handleResize();
    this.loop.start();

    void this.storage.connect('indexeddb', ['memory']).then(async () => {
      const existingProfile = await this.storage.getProfile('local-driver');
      const callsign = existingProfile?.callsign ?? 'Kestrel-01';
      if (!existingProfile) {
        await this.storage.saveProfile({
          id: 'local-driver',
          callsign,
          preferredColor: [0.92, 0.22, 0.14],
          totalPropsSmashed: 0,
          bestSpeedKmh: 0,
          updatedAt: Date.now(),
        });
      }
      this.realtime.connect('midtown-open', callsign, [0.92, 0.22, 0.14]);
    });
  }

  public stop(): void {
    this.loop.stop();
    this.input.detach();
    this.realtime.dispose();
    void this.storage.disconnect();
    this.ecs.dispose();
    this.renderer.dispose();
  }

  public handleResize(): void {
    const canvas = this.renderer.gl.canvas as HTMLCanvasElement;
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    this.renderer.resize(width, height);
    this.camera.aspect = width / Math.max(height, 1);
  }

  public resetVehicle(): void {
    const m = this.missions.getCurrentMission();
    this.vehicle.reset(m.spawn.x, m.spawn.y, m.spawn.z, m.spawn.yawRad);
    this.chaseCam.snapToVehicle(this.camera, this.vehicle);
  }

  public startMission(id: string): void {
    const m = this.missions.startMissionById(id, this.vehicle.propsSmashed);
    this.vehicle.reset(m.spawn.x, m.spawn.y, m.spawn.z, m.spawn.yawRad);
    this.chaseCam.snapToVehicle(this.camera, this.vehicle);
  }

  public restartMission(): void {
    const m = this.missions.restartCurrentMission(this.vehicle.propsSmashed);
    this.vehicle.reset(m.spawn.x, m.spawn.y, m.spawn.z, m.spawn.yawRad);
    this.chaseCam.snapToVehicle(this.camera, this.vehicle);
  }

  public cycleMission(): void {
    const m = this.missions.cycleMission(this.vehicle.propsSmashed);
    this.vehicle.reset(m.spawn.x, m.spawn.y, m.spawn.z, m.spawn.yawRad);
    this.chaseCam.snapToVehicle(this.camera, this.vehicle);
  }

  public resetArenaProps(): void {
    this.city.resetProps();
    this.vehicle.propsSmashed = 0;
  }

  public cycleCamera(): void {
    this.chaseCam.cycleMode();
  }

  public toggleRetroMode(): void {
    this.retroMode = !this.retroMode;
    this.renderer.retroResolutionScale = this.retroMode ? 0.45 : 1.0;
    this.handleResize();
  }

  public toggleFog(): void {
    this.fogEnabled = !this.fogEnabled;
    if (this.fogEnabled) {
      this.renderer.fog.near = 90;
      this.renderer.fog.far = 310;
    } else {
      this.renderer.fog.near = 900;
      this.renderer.fog.far = 1400;
    }
  }

  public async switchStorageDriver(driver: StorageDriverType): Promise<void> {
    await this.storage.switchAdapter(driver);
  }

  public async saveCurrentRun(callsign: string): Promise<RunRecordDTO> {
    const record: RunRecordDTO = {
      id: `run_${Date.now()}`,
      playerName: callsign,
      roomId: this.realtime.getStatus().roomId,
      topSpeedKmh: this.topSpeedKmh,
      propsSmashed: this.vehicle.propsSmashed,
      durationSec: Math.max(1, Math.round((Date.now() - this.sessionStartMs) / 1000)),
      createdAt: Date.now(),
    };
    await this.storage.saveRunRecord(record);
    await this.storage.saveProfile({
      id: 'local-driver',
      callsign,
      preferredColor: [0.92, 0.22, 0.14],
      totalPropsSmashed: this.vehicle.propsSmashed,
      bestSpeedKmh: this.topSpeedKmh,
      updatedAt: Date.now(),
    });
    return record;
  }

  private readonly fixedUpdate = (dt: number): void => {
    this.elapsedTime += dt;
    this.ecs.stepFixed(dt, this.elapsedTime);

    const speedKmh = Math.round(Math.abs(this.vehicle.forwardSpeedMs) * 3.6);
    if (speedKmh > this.topSpeedKmh) {
      this.topSpeedKmh = speedKmh;
    }
  };

  private readonly render = (alpha: number, fps: number): void => {
    this.lastFps = fps;
    this.ecs.stepRender(alpha, 1 / 60, this.elapsedTime);

    this.hudEmitAccum++;
    if (this.hudEmitAccum >= 3) {
      this.hudEmitAccum = 0;
      this.emitTelemetry();
    }
  };

  private emitTelemetry(): void {
    const speedMs = Math.abs(this.vehicle.forwardSpeedMs);
    const speedKmh = Math.round(speedMs * 3.6);
    const speedMph = Math.round(speedMs * 2.23694);

    let gear = 'N';
    let rpmNorm = 0.14;
    if (this.vehicle.forwardSpeedMs < -0.6) {
      gear = 'R';
      rpmNorm = clamp(speedMs / 20, 0.2, 0.95);
    } else if (speedKmh > 1) {
      const gearThresholds = [0, 36, 72, 112, 154, 195];
      let g = 1;
      for (let i = 1; i < gearThresholds.length; i++) {
        if (speedKmh >= gearThresholds[i]) {
          g = Math.min(5, i + 1);
        }
      }
      gear = String(g);
      const low = gearThresholds[g - 1];
      const high = gearThresholds[g];
      rpmNorm = clamp(0.25 + ((speedKmh - low) / Math.max(high - low, 1)) * 0.72, 0.2, 0.98);
    }

    const fwd = vec3.create();
    quat.getForward(fwd, this.vehicle.rotation);
    const playerHeadingRad = Math.atan2(fwd.x, -fwd.z);

    const remotePeers: MinimapPeerPose[] = [];
    const remoteEntities = this.ecs.query(RemoteVehicleComponent, TransformComponent);
    for (let i = 0; i < remoteEntities.length; i++) {
      const remote = this.ecs.requireComponent(remoteEntities[i], RemoteVehicleComponent);
      const tf = this.ecs.requireComponent(remoteEntities[i], TransformComponent);
      remotePeers.push({
        peerId: remote.peerId,
        name: remote.name,
        x: tf.position.x,
        z: tf.position.z,
      });
    }

    this.onTelemetry({
      speedKmh,
      speedMph,
      rpmNorm,
      gear,
      isDrifting: this.vehicle.isDrifting,
      airborne: this.vehicle.groundedCount === 0,
      propsSmashed: this.vehicle.propsSmashed,
      totalProps: this.city.props.length,
      topSpeedKmh: this.topSpeedKmh,
      cameraMode: this.chaseCam.mode,
      retroMode: this.retroMode,
      fogEnabled: this.fogEnabled,
      fps: this.lastFps,
      drawCalls: this.renderer.lastDrawCalls,
      ecsEntityCount: this.ecs.getEntityCount(),
      drawbridgeOpenRatio: this.city.drawbridgeOpenRatio,
      playerX: this.vehicle.position.x,
      playerZ: this.vehicle.position.z,
      playerHeadingRad,
      remotePeers,
      mission: this.missions.getHudState(this.vehicle.position, fwd),
    });
  }
}
