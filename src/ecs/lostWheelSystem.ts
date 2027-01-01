import type { DamageHandling } from '@metro/content';
import { type ECSWorld, type EntityId, System } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PlayerVehicleComponent, PoliceBrainComponent, TransformComponent } from '@metro/sim/ecs/components';
import { mat4, quat, type Quat, vec3, type Vec3 } from '@metro/sim/engine/math';
import { restRideHeight } from '@metro/sim/engine/physics';
import type { CitySim } from '@metro/sim/game/citySim';
import { leanOnCorner, LooseWheelTrack, lostWheelOf, type WheelPose } from '@metro/sim/game/looseWheel';
import { findVehicleSpec } from '@metro/sim/game/vehicles';
import type { GPUMesh, RenderItem } from '../engine/renderer';
import { wheelLayoutOf } from '../engine/vehicleMesh';
import { PlayerVisualComponent, RemoteVehicleComponent, RenderableComponent } from './presentationComponents';

type Dents = readonly [number, number, number, number];

/** What this system needs to know of a car, whoever drives it. */
interface Car {
  position: Readonly<Vec3>;
  rotation: Readonly<Quat>;
  vx: number;
  vz: number;
  wheelX: number;
  frontZ: number;
  rearZ: number;
  /** Height of the wheels' middle over the car's. */
  centerY: number;
  radiusM: number;
  widthM: number;
  dents: Dents;
}

interface Loose {
  track: LooseWheelTrack;
  ageSec: number;
  scale: number;
  item: RenderItem;
}

/** Told when a wheel breaks off, and while a car without one still slides. */
export interface LostWheelEffects {
  broke(at: Readonly<Vec3>): void;
  scrapes(at: Readonly<Vec3>): void;
}

const WIDTH_M = 0.26;
/** Slower than this a car without a wheel throws no sparks, m/s. */
const SCRAPE_MS = 2.5;

/**
 * A wrecked car stands on three wheels: the one at its worst corner is left
 * out of the picture and rolls off by itself, and the car leans on that
 * corner until it is repaired. Only looks; the simulation knows nothing of it.
 */
export class LostWheelSystem extends System {
  public readonly name = 'LostWheelSystem';
  public override readonly phase = 'presentation';
  /** In a replay: whether the player's car is wrecked in the moment shown; else null. */
  public playerInReplay: boolean | null = null;

  /** The wheel each wrecked car lost. */
  private readonly lost = new Map<EntityId, number>();
  private readonly loose: Loose[] = [];
  private readonly renderable = new RenderableComponent([]);
  private entity: EntityId | null = null;
  /** Below 0 while time runs back: then nothing breaks off. */
  private pace = 1;
  /** Time has passed since the last picture. */
  private stepped = false;

  private readonly pose: WheelPose = { x: 0, y: 0, z: 0, headingRad: 0, spinRad: 0, tiltRad: 0 };
  private readonly corner = vec3.create();
  private readonly at = vec3.create();
  private readonly turn = quat.identity();
  private readonly part = quat.identity();
  private readonly both = quat.identity();
  private readonly lean = mat4.create();
  private readonly leaned = mat4.create();

  constructor(
    private readonly city: () => Pick<CitySim, 'groundHeightAt' | 'spatialGrid'>,
    private readonly wheel: { mesh: GPUMesh; radiusM: number; texture: WebGLTexture },
    private readonly tuning: DamageHandling['lostWheel'],
    private readonly effects: LostWheelEffects,
  ) {
    super();
  }

  /** The wheel this car lost, or null. */
  public lostBy(id: EntityId): number | null {
    return this.lost.get(id) ?? null;
  }

  /** This much time has passed; below 0 it runs back. */
  public step(dt: number): void {
    this.pace = dt;
    this.stepped = true;
    for (let i = this.loose.length - 1; i >= 0; i--) {
      this.loose[i].ageSec += dt;
      if (this.loose[i].ageSec < 0 || this.loose[i].ageSec > this.tuning.staySec) this.loose.splice(i, 1);
    }
  }

  /** Nothing lies about any more: another place, or another moment of a replay. */
  public clear(): void {
    this.loose.length = 0;
    this.lost.clear();
  }

  public update(world: ECSWorld): void {
    this.entity ??= world.createEntity();
    if (!world.hasComponent(this.entity, RenderableComponent)) world.addComponent(this.entity, RenderableComponent, this.renderable);

    for (const id of world.query(PlayerVehicleComponent, PlayerVisualComponent)) {
      const { vehicle } = world.requireComponent(id, PlayerVehicleComponent);
      const visual = world.requireComponent(id, PlayerVisualComponent);
      const wheel = this.follow(id, this.playerInReplay ?? vehicle.disabledTimer > 0, () => this.carOf(vehicle), visual.wheelRenderItems[0].mesh);
      visual.lostWheel = wheel;
      const lean = wheel === null ? null : leanOnCorner(wheel, this.tuning.dropM, vehicle.config.halfWidth, vehicle.config.halfLength * 0.6);
      visual.leanPitch = lean?.pitch ?? 0;
      visual.leanRoll = lean?.roll ?? 0;
    }

    for (const id of world.query(KinematicBodyComponent, RenderableComponent)) {
      const { vehicle } = world.requireComponent(id, KinematicBodyComponent);
      if (!vehicle) continue;
      const wrecked = world.getComponent(id, PoliceBrainComponent)?.wrecked ?? vehicle.disabledTimer > 0;
      const shown = world.getComponent(id, ActiveComponent)?.active !== false;
      const [item] = world.requireComponent(id, RenderableComponent).items;
      const wheel = this.follow(id, wrecked && shown, () => this.carOf(vehicle));
      item.lostWheel = wheel ?? undefined;
      if (wheel === null) continue;
      const { pitch, roll } = leanOnCorner(wheel, this.tuning.dropM, vehicle.config.halfWidth, vehicle.config.halfLength * 0.6);
      quat.fromEulerYXZ(this.part, 0, pitch, roll);
      vec3.set(this.at, 0, -this.tuning.dropM / 4, 0);
      mat4.fromPositionQuatScale(this.lean, this.at, this.part, { x: 1, y: 1, z: 1 });
      mat4.multiply(this.leaned, item.worldMatrix, this.lean);
      item.worldMatrix.set(this.leaned);
    }

    for (const id of world.query(RemoteVehicleComponent, TransformComponent)) {
      const remote = world.requireComponent(id, RemoteVehicleComponent);
      if (remote.ghost) continue;
      const spec = findVehicleSpec(remote.vehicleId ?? '');
      const { position, rotation } = world.requireComponent(id, TransformComponent);
      const wheel = this.follow(id, remote.wrecked && !remote.outOfBubble && !!spec, () => ({
        position,
        rotation,
        vx: 0,
        vz: 0,
        wheelX: spec!.wheelTrackX,
        frontZ: spec!.wheelBaseFrontZ,
        rearZ: spec!.wheelBaseRearZ,
        centerY: wheelLayoutOf(spec!).centerY,
        radiusM: spec!.wheelRadius,
        widthM: spec!.wheelWidth,
        dents: remote.renderItems[0].deform ?? [0, 0, 0, 0],
      }));
      remote.lostWheel = wheel;
      const lean = wheel === null || !spec ? null : leanOnCorner(wheel, this.tuning.dropM, spec.halfWidth, spec.halfLength * 0.6);
      quat.fromEulerYXZ(remote.bodyNode.rotation, 0, lean?.pitch ?? 0, lean?.roll ?? 0);
    }

    for (const id of this.lost.keys()) if (!world.hasEntity(id)) this.lost.delete(id);
    this.stepped = false;
    this.place();
  }

  private carOf(vehicle: PlayerVehicleComponent['vehicle']): Car {
    const [w, , rear] = vehicle.wheels;
    return {
      position: vehicle.position,
      rotation: vehicle.rotation,
      vx: vehicle.velocity.x,
      vz: vehicle.velocity.z,
      wheelX: Math.abs(w.localOffset.x),
      frontZ: w.localOffset.z,
      rearZ: rear.localOffset.z,
      centerY: vehicle.config.wheelRadius - restRideHeight(vehicle.config),
      radiusM: vehicle.config.wheelRadius,
      widthM: WIDTH_M,
      dents: vehicle.deformLevels,
    };
  }

  /** Keeps track of one car: which wheel it is without, if any. One that has just been wrecked loses it here. */
  private follow(id: EntityId, wrecked: boolean, car: () => Car, mesh: GPUMesh = this.wheel.mesh): number | null {
    if (!wrecked) {
      this.lost.delete(id);
      return null;
    }
    const before = this.lost.get(id);
    if (before !== undefined && this.pace <= 0) return before;
    const c = car();
    const wheel = before ?? lostWheelOf(c.dents);
    const side = wheel % 2 === 0 ? -1 : 1;
    vec3.set(this.corner, c.wheelX * side, c.centerY, wheel < 2 ? c.frontZ : c.rearZ);
    quat.rotateVec3(this.corner, c.rotation, this.corner);
    vec3.add(this.corner, this.corner, c.position);
    if (before !== undefined) {
      if (this.stepped && Math.hypot(c.vx, c.vz) > SCRAPE_MS) this.effects.scrapes(this.corner);
      return wheel;
    }
    this.lost.set(id, wheel);
    if (this.pace > 0) this.launch(c, side, mesh);
    return wheel;
  }

  private launch(c: Car, side: number, mesh: GPUMesh): void {
    const { x, y, z } = this.corner;
    const fwd = quat.getForward(vec3.create(), c.rotation);
    const from = { x, y, z, headingRad: Math.atan2(-fwd.x, -fwd.z), vx: c.vx, vz: c.vz, side, radiusM: c.radiusM, widthM: c.widthM };
    if (this.loose.length >= this.tuning.most) this.loose.shift();
    this.loose.push({
      track: new LooseWheelTrack(from, this.tuning, this.city()),
      ageSec: 0,
      scale: mesh === this.wheel.mesh ? c.radiusM / this.wheel.radiusM : 1,
      item: {
        mesh,
        texture: this.wheel.texture,
        worldMatrix: mat4.create(),
        tint: [1, 1, 1, 1],
        boundingCenter: vec3.create(x, y, z),
        boundingScale: 2.2,
        materialKind: 'car_paint',
      },
    });
    this.effects.broke(this.corner);
  }

  private place(): void {
    const { items } = this.renderable;
    items.length = 0;
    for (const { track, ageSec, scale, item } of this.loose) {
      const p = track.at(ageSec, this.pose);
      quat.fromEulerYXZ(this.turn, p.headingRad, 0, 0);
      quat.fromEulerYXZ(this.part, 0, 0, p.tiltRad);
      quat.multiply(this.both, this.turn, this.part);
      quat.fromEulerYXZ(this.part, 0, p.spinRad, 0);
      quat.multiply(this.turn, this.both, this.part);
      vec3.set(this.at, p.x, p.y, p.z);
      mat4.fromPositionQuatScale(item.worldMatrix, this.at, this.turn, { x: scale, y: scale, z: scale });
      vec3.copy(item.boundingCenter, this.at);
      items.push(item);
    }
  }
}
