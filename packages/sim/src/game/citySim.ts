import { quat, vec3 } from '../engine/math';
import { DynamicPropBody, SpatialHashGrid, StaticCollider, SurfaceType } from '../engine/physics';
import { PropGrid } from '../engine/propGrid';
import { CityBake, CityRoadGraph, groundHeightAt, surfaceAt, waterRespawn } from './cityBake';
import { drawbridgeAngleRad, drawbridgeOpenRatio, poseDrawbridgeColliders } from './drawbridge';
import type { RespawnPose, RiverLayout } from './river';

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
  staticColliders: StaticCollider[];
  circuitActive: boolean;
  props: DynamicPropBody[];
  /** Spatial index over `props`, rebuilt every fixed step after they move. */
  propGrid: PropGrid;
  roadGraph: CityRoadGraph;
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
  /** Height of the drivable ground at (x, z): AI cars ride on it (a bridge deck stands above the street). */
  groundHeightAt: (x: number, z: number, y?: number) => number;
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
  const baseColliders = bake.baseColliders;
  const activeStaticColliders: StaticCollider[] = [...baseColliders];
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build(activeStaticColliders);

  const seeds = bake.props;
  const props: DynamicPropBody[] = [];
  const populateProps = (): void => {
    props.length = 0;
    seeds.forEach((seed, i) => {
      props.push({
        id: i + 1,
        kind: seed.kind,
        position: vec3.create(seed.x, seed.y, seed.z),
        prevPosition: vec3.create(seed.x, seed.y, seed.z),
        rotation: quat.identity(),
        prevRotation: quat.identity(),
        velocity: vec3.create(0, 0, 0),
        angularVelocity: vec3.create(0, 0, 0),
        halfExtents: { ...seed.halfExtents },
        radius: seed.radius,
        mass: seed.mass,
        hitOnce: false,
        tint: [1, 1, 1, 1],
      });
    });
  };
  populateProps();
  const propGrid = new PropGrid(props);

  const { transit } = bake;
  const evalLoopPoint = (distAlong: number): { x: number; z: number; yawRad: number } => {
    if (!transit) return { x: 0, z: 0, yawRad: 0 };
    return trainLoopPoint(transit, distAlong);
  };

  const sim: CitySim = {
    bake,
    halfExtent: bake.halfExtent,
    spatialGrid,
    staticColliders: activeStaticColliders,
    circuitActive: false,
    props,
    propGrid,
    roadGraph: bake.roadGraph,
    drawbridgeAngleRad: 0,
    drawbridge: bake.drawbridge ?? undefined,
    river: bake.river ?? undefined,
    drawbridgeOpenRatio: 0,
    trainPose: evalLoopPoint(0),
    getSurfaceAt(x: number, z: number, y?: number): SurfaceType {
      return surfaceAt(bake, x, z, sim.drawbridgeOpenRatio, y);
    },
    groundHeightAt(x: number, z: number, y?: number): number {
      return groundHeightAt(bake, x, z, y);
    },
    respawnFromWater(x: number, z: number): RespawnPose {
      return waterRespawn(bake, x, z);
    },
    setCircuitMode(active: boolean): void {
      if (sim.circuitActive === active) return;
      sim.circuitActive = active;
      activeStaticColliders.length = 0;
      activeStaticColliders.push(...baseColliders);
      if (active) activeStaticColliders.push(...bake.circuitColliders);
      spatialGrid.build(activeStaticColliders);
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
      populateProps();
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
