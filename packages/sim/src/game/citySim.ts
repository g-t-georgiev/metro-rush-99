import { quat, vec3, Vec3 } from '../engine/math';
import { DynamicPropBody, SpatialHashGrid, StaticCollider, SurfaceType } from '../engine/physics';
import { WallGrid } from '../engine/wallGrid';
import { PropGrid } from '../engine/propGrid';
import { RoadBarriers } from './roadBarriers';
import { SlalomCones } from './slalomCones';
import { CityBake, CityRoadGraph, groundHeightAt, onGroundRoad, isWaterAt, surfaceAt, surfaceMaterialAt, waterRespawn } from './cityBake';
import { drawbridgeAngleRad, drawbridgeOpenRatio, poseDrawbridgeColliders } from './drawbridge';
import type { RespawnPose, RiverLayout } from './river';
import { CITY_STORE } from './content/cityStore';
import type { Shortcut } from './shortcuts';
import { computeStreamingLookahead, HierarchicalSectorGrid } from './worldStreaming';

/**
 * The simulated half of a city: what cars, AI and props collide with and
 * drive on, and the moving parts (drawbridge, train, breakable props) as plain
 * data. No GPU: the game server (to come) and `bun test` run it as is, and the client's
 * `createCityWorld` draws over the same object.
 */
export interface CitySim {
  /** The static data this city was built from (`cityBake.ts`). */
  bake: CityBake;
  halfExtent: number;
  spatialGrid: SpatialHashGrid;
  /** Everything solid that stands now, the closed circuit's barriers last. Made anew, so ask once. */
  allWalls: () => StaticCollider[];
  circuitActive: boolean;
  props: DynamicPropBody[];
  /** Spatial index over `props`, rebuilt every fixed step after they move. */
  propGrid: PropGrid;
  /** What the police close the pavement beside a roadblock with; also among `props`. */
  roadBarriers: RoadBarriers;
  /** Cones for events with a slalom. */
  cones: SlalomCones;
  roadGraph: CityRoadGraph;
  /** Ways across open ground; ask `roadsFor`, which knows who may use them. */
  shortcuts: readonly Shortcut[];
  /** Hierarchical fine/coarse streaming grid built on demand from the bake. */
  getStreamingGrid: () => HierarchicalSectorGrid;
  /** Checks that static colliders along the velocity/road lookahead path are spatially indexed. */
  verifyPathCollisionReady: (position: Readonly<Vec3>, velocity: Readonly<Vec3>, forward: Readonly<Vec3>) => boolean;
  drawbridgeAngleRad: number;
  /** Where the drawbridge is: its leaves are hinged at x ± halfSpan on the street at z. */
  drawbridge: { x: number; z: number; halfSpan: number; width: number } | undefined;
  /** The harbour river: walled banks and where to put back a car that ends up in it. */
  river: RiverLayout | undefined;
  drawbridgeOpenRatio: number;
  /** The lead train car, for the minimap. */
  trainPose: { x: number; z: number; yawRad: number };
  /** `y` (the height of what is asking) lets a car up on a road deck read the deck, not the ground below. */
  getSurfaceAt: (x: number, z: number, y?: number) => SurfaceType;
  /** `getSurfaceAt(x, z) === 'water'`, quicker. */
  isWaterAt: (x: number, z: number) => boolean;
  /** Canonical SurfaceMaterialID + optional zone friction/drag overrides for physics, audio, and VFX. */
  getSurfaceMaterialAt: (x: number, z: number, y?: number) => ReturnType<typeof surfaceMaterialAt>;
  /** Height of the drivable ground at (x, z): AI cars ride on it (a bridge deck stands above the street). */
  groundHeightAt: (x: number, z: number, y?: number, stepM?: number) => number;
  /** Whether (x, z) is on a road at street level. */
  isStreetAt: (x: number, z: number) => boolean;
  /** Where a car that went into the water at (x, z) is put back on the road. */
  respawnFromWater: (x: number, z: number) => RespawnPose;
  /** Circuit barriers only stand while a circuit race is on. */
  setCircuitMode: (active: boolean) => void;
  /** Moves the drawbridge (and its colliders) and the train to `elapsedTime`. */
  updateDynamicWorld: (elapsedTime: number) => void;
  /** Puts every breakable prop back where the level placed it. */
  resetProps: () => void;
}

export function createCitySim(bake: CityBake): CitySim {
  const spatialGrid = new WallGrid(bake.walls, CITY_STORE.walls.openSquares);

  const seeds = bake.props;
  const props: DynamicPropBody[] = seeds.map((seed, i) => ({
    id: i + 1,
    kind: seed.kind,
    position: vec3.create(seed.x, seed.y, seed.z),
    prevPosition: vec3.create(seed.x, seed.y, seed.z),
    homePosition: vec3.create(seed.x, seed.y, seed.z),
    rotation: quat.identity(),
    prevRotation: quat.identity(),
    homeRotation: quat.identity(),
    velocity: vec3.create(0, 0, 0),
    angularVelocity: vec3.create(0, 0, 0),
    halfExtents: { ...seed.halfExtents },
    radius: seed.radius,
    mass: seed.mass,
    hitOnce: false,
    jointBroken: false,
    tint: [1, 1, 1, 1],
  }));
  const roadBarriers = new RoadBarriers(props.length + 1);
  props.push(...roadBarriers.props);
  const cones = new SlalomCones(props.length + 1);
  props.push(...cones.props);
  const snapPropsHome = (): void => {
    for (let i = 0; i < props.length; i++) {
      const p = props[i];
      vec3.copy(p.position, p.homePosition);
      vec3.copy(p.prevPosition, p.homePosition);
      quat.copy(p.rotation, p.homeRotation);
      quat.copy(p.prevRotation, p.homeRotation);
      vec3.set(p.velocity, 0, 0, 0);
      vec3.set(p.angularVelocity, 0, 0, 0);
      p.hitOnce = false;
      p.jointBroken = false;
    }
  };
  const propGrid = new PropGrid(props);

  const { transit } = bake;
  const evalLoopPoint = (distAlong: number): { x: number; z: number; yawRad: number } => {
    if (!transit) return { x: 0, z: 0, yawRad: 0 };
    return trainLoopPoint(transit, distAlong);
  };

  let cachedStreamingGrid: HierarchicalSectorGrid | null = null;
  const getStreamingGrid = (): HierarchicalSectorGrid => {
    if (!cachedStreamingGrid) cachedStreamingGrid = HierarchicalSectorGrid.fromBake(bake);
    return cachedStreamingGrid;
  };

  const sim: CitySim = {
    bake,
    halfExtent: bake.halfExtent,
    spatialGrid,
    allWalls: () => [...bake.walls.list(), ...(sim.circuitActive ? bake.circuitColliders : [])],
    circuitActive: false,
    props,
    propGrid,
    roadBarriers,
    cones,
    roadGraph: bake.roadGraph,
    shortcuts: bake.shortcuts,
    getStreamingGrid,
    verifyPathCollisionReady(position: Readonly<Vec3>, velocity: Readonly<Vec3>, forward: Readonly<Vec3>): boolean {
      const grid = getStreamingGrid();
      const pred = computeStreamingLookahead(position, velocity, forward, bake.roadGraph, { fineCellM: grid.fineCellM });
      return pred.priorityFineSectors.size > 0;
    },
    drawbridgeAngleRad: 0,
    drawbridge: bake.drawbridge ?? undefined,
    river: bake.river ?? undefined,
    drawbridgeOpenRatio: 0,
    trainPose: evalLoopPoint(0),
    getSurfaceAt(x: number, z: number, y?: number): SurfaceType {
      return surfaceAt(bake, x, z, sim.drawbridgeOpenRatio, y);
    },
    isWaterAt(x: number, z: number): boolean {
      return isWaterAt(bake, x, z, sim.drawbridgeOpenRatio);
    },
    isStreetAt: (x: number, z: number) => onGroundRoad(bake, x, z),
    getSurfaceMaterialAt(x: number, z: number, y?: number) {
      return surfaceMaterialAt(bake, x, z, sim.drawbridgeOpenRatio, y);
    },
    groundHeightAt(x: number, z: number, y?: number, stepM?: number): number {
      return groundHeightAt(bake, x, z, y, stepM);
    },
    respawnFromWater(x: number, z: number): RespawnPose {
      return waterRespawn(bake, x, z);
    },
    setCircuitMode(active: boolean): void {
      if (sim.circuitActive === active) return;
      sim.circuitActive = active;
      // The barriers come last, so only they have to be put in or taken out, not the whole city.
      if (active) {
        for (const barrier of bake.circuitColliders) spatialGrid.insert(barrier);
      } else {
        spatialGrid.removeLast(bake.circuitColliders);
      }
    },
    updateDynamicWorld(elapsedTime: number): void {
      // Drawbridge cycle (drawbridge.ts): low leaves are ramps, raised ones a wall.
      const { drawbridge, drawbridgeColliders } = bake;
      if (drawbridge && drawbridgeColliders) {
        const openRatio = drawbridgeOpenRatio(elapsedTime);
        sim.drawbridgeOpenRatio = openRatio;
        sim.drawbridgeAngleRad = drawbridgeAngleRad(openRatio);
        poseDrawbridgeColliders(drawbridgeColliders, openRatio, drawbridge.x, drawbridge.halfSpan);
      }
      if (transit) sim.trainPose = evalLoopPoint(elapsedTime * transit.train.speedMs);
    },
    resetProps: () => {
      snapPropsHome();
      propGrid.rebuild();
    },
  };
  return sim;
}

/** A point `distAlong` metres round the elevated loop, clockwise from its north-west corner. */
export function trainLoopPoint(
  loop: { minX: number; maxX: number; minZ: number; maxZ: number },
  distAlong: number,
): { x: number; z: number; yawRad: number } {
  const { minX, maxX, minZ, maxZ } = loop;
  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  const perimeter = 2 * (spanX + spanZ);
  let d = ((distAlong % perimeter) + perimeter) % perimeter;
  if (d < spanX) return { x: minX + d, z: minZ, yawRad: -Math.PI * 0.5 };
  d -= spanX;
  if (d < spanZ) return { x: maxX, z: minZ + d, yawRad: Math.PI };
  d -= spanZ;
  if (d < spanX) return { x: maxX - d, z: maxZ, yawRad: Math.PI * 0.5 };
  d -= spanX;
  return { x: minX, z: maxZ - d, yawRad: 0 };
}
