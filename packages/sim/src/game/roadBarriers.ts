import { ContentFormat } from '@metro/content';
import { quat, vec3 } from '../engine/math';
import { raycastWorld, type DynamicPropBody, type StaticCollider } from '../engine/physics';
import type { CitySim } from './citySim';
import { GAME_CONTENT } from './content/catalog';
import type { RoadblockSite, RoadblockSlot } from './policeTactics';
import type { CarSize } from './roadblockShape';

/*
 * The barriers the police put on the pavement either side of a roadblock, so
 * the only easy way past is the one they left. They are breakable props that
 * wait in store until a roadblock needs them: heavy enough to cost a car
 * speed, but they give way.
 */

const PREFAB_ID = 'police_barrier';
/** Enough for a roadblock with more of the last one's still in the player's view. */
const IN_STORE = 16;
/** Never set out where this little room is left: it would stand in the wall. */
const MIN_ROOM_M = 0.6;
/** Clear of a car parked right at the kerb, so it does not push them over. */
const OFF_CAR_M = 0.2;
/** How finely the ground beside the road is looked at. */
const LOOK_STEP_M = 0.25;
/** A wall this high stops a car. */
const BUMPER_Y_M = 0.5;
const UP = vec3.create(0, 1, 0);

export interface BarrierPose {
  x: number;
  z: number;
  yawRad: number;
}

/** What is beside the road. */
export interface BesideRoad {
  /** Metres from a point to the first wall in a (unit) direction, at most `maxM`. */
  wallAt(x: number, z: number, dirX: number, dirZ: number, maxM: number): number;
  /** Whether a barrier can stand here: level ground, not water, not another road. */
  standsAt(x: number, z: number): boolean;
}

/**
 * Where barriers stand to close `besideM` of ground either side of a
 * roadblock, or as much as there is up to a wall, water or another road, with
 * no gap wider than `maxGapM`. Each row starts at the kerb (or just clear of a
 * car that stands at it), level with the car nearest to it, so a way through left at the kerb is no wider than meant.
 */
export function barriersBeside(
  site: Readonly<RoadblockSite>,
  slots: readonly RoadblockSlot[],
  car: Readonly<CarSize>,
  barrier: Readonly<{ widthM: number; depthM: number }>,
  besideM: number,
  maxGapM: number,
  ground: BesideRoad,
): BarrierPose[] {
  const out: BarrierPose[] = [];
  const half = site.halfWidth;
  if (besideM <= 0 || half === undefined) return out;
  const at = (across: number, along: number) => ({ x: site.x - site.dirZ * across + site.dirX * along, z: site.z + site.dirX * across + site.dirZ * along });
  for (const side of [-1, 1] as const) {
    // The corner of a parked car that is nearest to this kerb.
    let nearest = -Infinity;
    let along = 0;
    for (const s of slots) {
      const fx = -Math.sin(s.headingRad);
      const fz = -Math.cos(s.headingRad);
      for (const l of [-0.5, 0.5]) {
        for (const w of [-0.5, 0.5]) {
          const dx = s.x + fx * l * car.lengthM - fz * w * car.widthM - site.x;
          const dz = s.z + fz * l * car.lengthM + fx * w * car.widthM - site.z;
          const across = side * (dz * site.dirX - dx * site.dirZ);
          if (across <= nearest) continue;
          nearest = across;
          along = dx * site.dirX + dz * site.dirZ;
        }
      }
    }
    const kerb = at(side * half, along);
    let room = ground.wallAt(kerb.x, kerb.z, -site.dirZ * side, site.dirX * side, besideM);
    for (let m = LOOK_STEP_M / 2; m < room; m += LOOK_STEP_M) {
      const p = at(side * (half + m), along);
      if (!ground.standsAt(p.x, p.z)) room = m - LOOK_STEP_M / 2;
    }
    const start = Math.max(0, nearest - half + OFF_CAR_M);
    room -= start;
    if (room < MIN_ROOM_M) continue;
    const count = Math.ceil((room + maxGapM) / (barrier.widthM + maxGapM) - 1e-9);
    // Where they do not fit side by side they are turned until they do.
    const each = Math.min(barrier.widthM, room / count);
    let turn = 0;
    while (turn < Math.PI / 2 && barrier.widthM * Math.cos(turn) + barrier.depthM * Math.sin(turn) > each + 1e-6 && each < barrier.widthM) turn += 0.02;
    const step = count > 1 ? (room - each) / (count - 1) : 0;
    for (let i = 0; i < count; i++) {
      const p = at(side * (half + start + each / 2 + i * step), along);
      out.push({ ...p, yawRad: Math.atan2(-site.dirX, -site.dirZ) + side * turn });
    }
  }
  return out;
}

/** What is beside the roads of this city, for barriers on street level. */
export function groundBeside(city: Pick<CitySim, 'spatialGrid' | 'getSurfaceAt' | 'groundHeightAt' | 'isStreetAt'>): BesideRoad {
  const walls: StaticCollider[] = [];
  return {
    wallAt(x, z, dirX, dirZ, maxM) {
      walls.length = 0;
      city.spatialGrid.queryRadius(x, z, maxM + 1, walls);
      return raycastWorld({ x, y: BUMPER_Y_M, z }, { x: dirX, y: 0, z: dirZ }, maxM, walls)?.distance ?? maxM;
    },
    standsAt: (x, z) => !city.isStreetAt(x, z) && city.getSurfaceAt(x, z, BUMPER_Y_M) !== 'water' && Math.abs(city.groundHeightAt(x, z, BUMPER_Y_M)) < 0.1,
  };
}

/** The city's store of police barriers. */
export class RoadBarriers {
  public readonly size: Readonly<{ widthM: number; depthM: number }>;
  /** All of them, `stored` or out on the street; they are among the city's props. */
  public readonly props: readonly DynamicPropBody[];
  private next = 0;

  constructor(firstId: number) {
    const prefab = GAME_CONTENT.get(ContentFormat.Structure, PREFAB_ID);
    if (!prefab?.size || !prefab.breakable) throw new Error(`No breakable prop "${PREFAB_ID}" with a size in content/catalog/structures/`);
    const [width, height, depth] = prefab.size;
    const { mass, radius = Math.hypot(width, depth) / 2 } = prefab.breakable;
    this.size = { widthM: width, depthM: depth };
    this.props = Array.from({ length: IN_STORE }, (_, i): DynamicPropBody => ({
      id: firstId + i,
      kind: 'barrier',
      position: vec3.create(0, height / 2, 0),
      prevPosition: vec3.create(0, height / 2, 0),
      homePosition: vec3.create(0, height / 2, 0),
      rotation: quat.identity(),
      prevRotation: quat.identity(),
      homeRotation: quat.identity(),
      velocity: vec3.create(0, 0, 0),
      angularVelocity: vec3.create(0, 0, 0),
      halfExtents: { x: width / 2, y: height / 2, z: depth / 2 },
      radius,
      mass,
      hitOnce: false,
      jointBroken: false,
      tint: [1, 1, 1, 1],
      stored: true,
    }));
  }

  /** Stands barriers at these places, as many as are in store. */
  public setOut(poses: readonly BarrierPose[]): void {
    let i = 0;
    for (const p of this.props) {
      if (i === poses.length) return;
      if (!p.stored) continue;
      const { x, z, yawRad } = poses[i++];
      vec3.set(p.homePosition, x, p.halfExtents.y, z);
      quat.fromAxisAngle(p.homeRotation, UP, yawRad);
      vec3.copy(p.position, p.homePosition);
      vec3.copy(p.prevPosition, p.homePosition);
      quat.copy(p.rotation, p.homeRotation);
      quat.copy(p.prevRotation, p.homeRotation);
      vec3.set(p.velocity, 0, 0, 0);
      vec3.set(p.angularVelocity, 0, 0, 0);
      p.hitOnce = false;
      p.jointBroken = false;
      p.stored = false;
    }
  }

  /** Takes one barrier back into store unless the player sees it; called every step, it gets them all. */
  public clearUnseen(inView: (x: number, z: number) => boolean): void {
    this.next = (this.next + 1) % this.props.length;
    const p = this.props[this.next];
    if (!p.stored && !inView(p.position.x, p.position.z)) p.stored = true;
  }

  /** Notes which are out and where, for a rewind; `out` is reused. */
  public keep(out: number[]): void {
    this.props.forEach((p, i) => {
      out[i * 5] = p.stored ? 1 : 0;
      out[i * 5 + 1] = p.homePosition.x;
      out[i * 5 + 2] = p.homePosition.z;
      out[i * 5 + 3] = p.homeRotation.y;
      out[i * 5 + 4] = p.homeRotation.w;
    });
  }

  /** Has them out, and in store, as noted. Where each lies is for the props' own rewind. */
  public putBack(was: readonly number[]): void {
    this.props.forEach((p, i) => {
      p.stored = was[i * 5] === 1;
      p.homePosition.x = was[i * 5 + 1];
      p.homePosition.z = was[i * 5 + 2];
      p.homeRotation.y = was[i * 5 + 3];
      p.homeRotation.w = was[i * 5 + 4];
    });
  }

  /** Takes them all back at once, for a fresh start. */
  public clear(): void {
    for (const p of this.props) p.stored = true;
  }
}
