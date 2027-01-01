import { runSteps, type Steps } from '@metro/sim/engine/steps';
import { Material } from '@metro/content';
import { mat4, Mat4, quat, vec3, Vec3 } from '@metro/sim/engine/math';
import {
  createBoxMesh,
  createCylinderMesh,
  createFlatMesh,
  mergePlacedMeshes,
  MeshData,
  PlacedMesh,
  createElevatedTrainCarMesh,
  createPlaneMesh,
  createRampMesh,
} from '../engine/mesh';
import { GPUMesh, InstancedMeshBatch, RenderItem, WebGL2Renderer } from '../engine/renderer';
import { ProceduralTextureSet } from '../engine/textures';
import { CityMapLayout, RGBA, StaticPiece } from '@metro/sim/game/cityBake';
import { CitySim, trainLoopPoint } from '@metro/sim/game/citySim';
import { CROSSWALK_WIDTH_M } from '@metro/sim/game/crosswalks';
import { STOP_LINE_HALF_M } from '@metro/sim/game/roadMarkings';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import { type DrawnGate, EXIT_BARRIER_OUT_M, exitGates, LEAST_ACROSS, poseGate } from './exitGates';
import { BRIDGE_RAIL_HEIGHT_M, BRIDGE_RAIL_IN_M } from '@metro/sim/game/drawbridge';
import { quayWalls } from '@metro/sim/game/river';
import { AreaPolygon, triangulate } from '@metro/sim/game/areas';
import { SIDEWALK_M } from '@metro/sim/game/cityBake';
import { RaisedRoadIndex } from './raisedRoads';
import { roadTileSteps } from './roadTiles';
import { SignalLights } from './signalLights';
import { ARROW_LENGTH_M, oneWayArrows, oneWaySigns, SIGN_HALF_M, SIGN_HEIGHT_M } from './oneWaySigns';
import { createArrowMesh, createNoEntrySignMesh, createOneWaySignMesh } from '../engine/oneWayMeshes';
import { inBox, placeStreetTrees, StreetTree, wallGrid } from './streetTrees';
import { LAMP_ARM_M, LAMP_HEIGHT_M, StreetLamp, streetLampSteps } from './streetLights';
import { buildSweptRoadMeshes } from '../engine/trackSweepMesh';
import type { TextureMipStreamer } from '../engine/mipStreamer';
import {
  buildClipmapGroundMeshes,
  buildHorizonSkylineMesh,
  OUTSKIRTS_M,
  CityStreamingDirector,
} from './worldStreamingRuntime';

/** Paint on a one-way road: just over the highest of the road layers. */
const ARROW_Y = 0.062;

export type {
  CityBake,
  CityBlockRect,
  CityMapLayout,
  CityRoadGraph,
  CityRoadNode,
  GroundRect,
} from '@metro/sim/game/cityBake';
export { buildRoadNodes, ROAD_HALF_WIDTH_M, splitAroundRoads } from '@metro/sim/game/cityBake';
export type { CitySim } from '@metro/sim/game/citySim';
export { createCitySim } from '@metro/sim/game/citySim';

/*
 * The visual half of a city: meshes, instanced batches and the per-frame
 * animation (signals, drawbridge, train, props) built over a `CityBake`.
 */

/** A city with its visuals: the same object as its `CitySim`, with meshes and batches added. */
export interface CityWorld extends CitySim {
  staticRenderItems: RenderItem[];
  streamedRenderItems: RenderItem[];
  circuitRenderItems: RenderItem[];
  crateBatch: InstancedMeshBatch;
  barrelBatch: InstancedMeshBatch;
  poleBatch: InstancedMeshBatch;
  hydrantBatch: InstancedMeshBatch;
  /** Traffic light posts and lamps (lamps change with the cycle). */
  signals: SignalLights;
  /** Zebra stripes of every crosswalk (static). */
  crosswalkBatch: InstancedMeshBatch;
  /** Street lamps (visual only): where they stand and where their light comes from. */
  streetLamps: StreetLamp[];
  /** Their posts and arms, and their heads (which glow after dark). */
  lampPostBatch: InstancedMeshBatch;
  lampHeadBatch: InstancedMeshBatch;
  /** Every instanced batch of the city, in draw order. */
  batches: InstancedMeshBatch[];
  /** The minimap's blocks, recoloured by the theme. */
  mapLayout: CityMapLayout;
  /** Optional Phase 3 open-world streaming & HLOD director. */
  streamingDirector?: CityStreamingDirector;
  /** Advances lookahead streaming, GPU upload budgets, and dithered LOD crossfades. */
  updateStreaming?: (
    playerPos: Readonly<Vec3>,
    playerVel: Readonly<Vec3>,
    playerFwd: Readonly<Vec3>,
    cameraPos: Readonly<Vec3>,
    useDither: boolean,
  ) => void;
  /** Disposes streaming workers and pools when the world unmounts. */
  disposeVisuals?: () => void;
  /** The gates at the edge of the map, moved by `ExitGateSystem`. */
  exitGates: DrawnGate[];
  /** Poses the signals, drawbridge leaves and train cars from the sim's state at `elapsedTime`; `eye`: only the lights near the camera are drawn. */
  updateVisuals: (elapsedTime: number, eye?: Readonly<Vec3>) => void;
  updatePropInstances: (alpha: number) => void;
}

function makeTransform(x: number, y: number, z: number, yawRad = 0): Mat4 {
  const m = mat4.create();
  const q = quat.identity();
  if (yawRad !== 0) quat.fromEulerYXZ(q, yawRad, 0, 0);
  mat4.fromPositionQuatScale(m, { x, y, z }, q, { x: 1, y: 1, z: 1 });
  return m;
}

const LEAF_AXIS: Readonly<Vec3> = { x: 0, y: 0, z: 1 };
const LEAF_SCALE: Readonly<Vec3> = { x: 1, y: 1, z: 1 };
/** Zebra stripes: 9 painted bars, 1 m wide every 2 m, across the 20 m road. */
const ZEBRA_STRIPES_HALF = 4;
const ZEBRA_STRIPE_PITCH_M = 2;
const ZEBRA_STRIPE_WIDTH_M = 1;
const ZEBRA_TINT: RGBA = [0.9, 0.9, 0.86, 1];
/** Tints above 1 keep the lit lamp bright under dim lighting. */
/** Grass texture repeats every this many metres. */
const GRASS_TILE_M = 136 / 14;
/** Facade textures repeat about every 10 m; other materials four times across. */
const FACADE_MATERIALS: ReadonlySet<Material> = new Set(['glass', 'brick', 'limestone']);
const BOUNDARY_WALL_HEIGHT_M = 6.5;
const BOUNDARY_WALL_THICKNESS_M = 4;
/** The road-closed barrier where a road leaves town. */
const EXIT_BARRIER_HEIGHT_M = 1.1;

function materialTexture(textures: ProceduralTextureSet, material: Material): WebGLTexture {
  const table: Record<Material, WebGLTexture> = {
    limestone: textures.buildingLimestone,
    brick: textures.buildingBrick,
    glass: textures.buildingGlass,
    concrete: textures.concreteWall,
    steel: textures.concreteWall,
    asphalt: textures.asphaltRoad,
    grass: textures.grassPark,
    water: textures.waterRiver,
    paving: textures.sidewalkTile,
    hazard: textures.rampHazard,
  };
  return table[material];
}

/**
 * Builds a city's visuals over its bake. `mapColors` recolours minimap blocks
 * by material (the theme's map colours); without it the bake's own colours stay.
 */
export interface CityWorldOptions {
  /** Enables dynamic sector streaming, background worker decoding, HLOD clusters, and GPU upload budgets. */
  streaming?: boolean;
  mipStreamer?: TextureMipStreamer;
  initialFocus?: Vec3;
  /** Told how to free what the renderer does not own (the streaming worker), as soon as it exists. */
  own?: (dispose: () => void) => void;
}

export function createCityWorld(...args: Parameters<typeof cityWorldSteps>): CityWorld {
  return runSteps(cityWorldSteps(...args));
}

/** `createCityWorld`, with places to take a break. */
export function* cityWorldSteps(
  renderer: WebGL2Renderer,
  textures: ProceduralTextureSet,
  sim: CitySim,
  mapColors?: Partial<Record<Material, string>>,
  options: CityWorldOptions = {},
): Steps<CityWorld> {
  /** Marks a place for a break; `done` is a rough share of the roads or of the dressing. */
  const at = (part: 'roadworks' | 'dressing', done: number) => ({ part, done });
  const { bake } = sim;
  const { halfExtent, avenuesX, streetsZ } = bake;
  const staticRenderItems: RenderItem[] = [];
  const streamedRenderItems: RenderItem[] = [];
  const circuitRenderItems: RenderItem[] = [];
  const mapSize = halfExtent * 2;

  const pushItem = (
    list: RenderItem[],
    mesh: GPUMesh,
    texture: WebGLTexture,
    x: number,
    y: number,
    z: number,
    opts: { yawRad?: number; tint?: RGBA; boundingY?: number; boundingScale?: number; castShadow?: boolean; noDistanceCull?: boolean } = {},
  ): RenderItem => {
    const item: RenderItem = {
      mesh,
      texture,
      worldMatrix: makeTransform(x, y, z, opts.yawRad ?? 0),
      tint: opts.tint ?? [1, 1, 1, 1],
      boundingCenter: { x, y: opts.boundingY ?? y, z },
      boundingScale: opts.boundingScale ?? 1.2,
    };
    if (opts.castShadow === false) item.castShadow = false;
    if (opts.noDistanceCull) item.noDistanceCull = true;
    list.push(item);
    return item;
  };

  // 1. Clipmap ground tiers (inner dense grid + mid suburban ring + outer coarse horizon terrain).
  const clipmaps = buildClipmapGroundMeshes(halfExtent, OUTSKIRTS_M);
  pushItem(staticRenderItems, renderer.uploadMesh(clipmaps.inner), textures.asphaltGrid, 0, 0, 0, {
    boundingScale: 2.0,
    castShadow: false,
  });
  const roadMesh = renderer.uploadMesh(createPlaneMesh(20, mapSize, 1, 32, [1, 1, 1]));
  for (const ax of avenuesX) pushItem(staticRenderItems, roadMesh, textures.asphaltRoad, ax, 0.02, 0, { boundingY: 0, boundingScale: 1.5, castShadow: false });
  for (const sz of streetsZ) {
    pushItem(staticRenderItems, roadMesh, textures.asphaltRoad, 0, 0.025, sz, { yawRad: Math.PI * 0.5, boundingY: 0, boundingScale: 1.5, castShadow: false });
  }
  // The roads. A function of its own works them out: what it needs only for that goes when it is done,
  // while everything that any function in here uses stays for as long as the city does.
  const { nodes: roadNodes } = bake.roadGraph;
  const roadTiles = yield* roadTileSteps(bake);
  // Where a raised road is cut off at the border, a barrier across it.
  const gatesOut = exitGates(bake);
  for (const ex of bake.elevatedEdgeExits) {
    const gate = gatesOut.get(ex.node);
    const halfM = ex.halfWidth - 0.3;
    for (const [a, b] of wallRuns(-halfM, halfM, gate ? [[gate.from, gate.to]] : [])) {
      if (b - a < 0.5) continue;
      const mid = (a + b) / 2;
      pushItem(
        staticRenderItems,
        renderer.uploadMesh(createBoxMesh(b - a, EXIT_BARRIER_HEIGHT_M, 0.7, [1, 1, 1], Math.max(1, (b - a) / 3))),
        textures.rampHazard,
        ex.edgeX - ex.dirZ * mid,
        ex.y + EXIT_BARRIER_HEIGHT_M * 0.5,
        ex.edgeZ + ex.dirX * mid,
        { yawRad: Math.atan2(ex.dirX, ex.dirZ), boundingScale: 1.3 },
      );
    }
  }
  // The gates in those barriers and in the ones at ground level: arms on posts.
  const drawnGates: DrawnGate[] = [];
  const { armAtM, armHighM, armThickM } = STREET_RULES.exits;
  for (const gate of gatesOut.values()) {
    const arms = gate.arms.map((arm) => {
      const postM = armAtM + armHighM;
      pushItem(staticRenderItems, renderer.uploadMesh(createBoxMesh(armThickM * 2.5, postM, armThickM * 2.5, [1, 1, 1], 0)), textures.concreteWall, arm.x, arm.y + postM / 2, arm.z);
      const mesh = renderer.uploadMesh(createBoxMesh(arm.lengthM, armHighM, armThickM, [1, 1, 1], Math.max(1, arm.lengthM / 2.5)));
      return pushItem(staticRenderItems, mesh, textures.rampHazard, arm.x, arm.y, arm.z, { boundingScale: 1.3 });
    });
    const drawn: DrawnGate = { gate, arms, open: 0 };
    poseGate(drawn);
    drawnGates.push(drawn);
  }
  let tilesDone = 0;
  for (const t of roadTiles) {
    const done = 0.5 + (tilesDone++ / roadTiles.length) * 0.5;
    for (const [parts, texture] of [
      [t.walk, textures.sidewalkTile],
      [t.roadPlain, textures.asphaltPlain],
      [t.road, textures.asphaltRoad],
      [t.roadOneWay, textures.asphaltOneWay],
      [t.concrete, textures.concreteWall],
    ] as const) {
      if (parts.length === 0) continue;
      yield at('roadworks', done);
      // Sidewalks lie flat; road tiles hold raised decks, which do cast.
      pushItem(staticRenderItems, renderer.uploadMesh(mergePlacedMeshes(parts, t.x, t.z)), texture, t.x, 0, t.z, {
        boundingY: 4,
        boundingScale: 1.05,
        castShadow: parts !== t.walk,
      });
    }
  }
  for (const sweep of bake.trackSweeps ?? []) {
    const swept = buildSweptRoadMeshes(sweep);
    const hasCustomProfile =
      sweep.surfaceId !== 'dry_asphalt' ||
      sweep.sections.some((s) => Math.abs(s.bankRad) > 1e-4 || Math.abs(s.crownCenter.y - s.center.y) > 1e-4);
    if (hasCustomProfile && swept.roadSurface.indices.length > 0) {
      const roadTex = sweep.surfaceId === 'grass' ? textures.grassPark : sweep.surfaceId === 'concrete' ? textures.sidewalkTile : textures.asphaltRoad;
      pushItem(staticRenderItems, renderer.uploadMesh(swept.roadSurface), roadTex, 0, 0.055, 0, {
        boundingScale: 1.8,
        castShadow: false,
      });
    }
    if (swept.kerbs) {
      pushItem(staticRenderItems, renderer.uploadMesh(swept.kerbs), textures.white, 0, 0.06, 0, {
        boundingScale: 1.8,
        castShadow: false,
      });
    }
    if (swept.guardrails) {
      pushItem(staticRenderItems, renderer.uploadMesh(swept.guardrails), textures.concreteWall, 0, 0.05, 0, {
        boundingScale: 1.8,
      });
    }
    if (swept.terrainSkirts) {
      pushItem(staticRenderItems, renderer.uploadMesh(swept.terrainSkirts), textures.grassPark, 0, 0.01, 0, {
        boundingScale: 1.8,
        castShadow: false,
      });
    }
  }

  yield at('dressing', 0);
  // 2. River channel and its quay walls.
  const { river } = bake;
  if (river) {
    pushItem(staticRenderItems, renderer.uploadMesh(createPlaneMesh(river.width, mapSize, 4, 48, [1, 1, 1])), textures.waterRiver, river.x, 0.04, 0, {
      boundingY: 0,
      boundingScale: 1.6,
      castShadow: false,
    });
    for (const wall of quayWalls(river)) {
      const w = wall.max.x - wall.min.x;
      const h = wall.max.y - wall.min.y;
      const d = wall.max.z - wall.min.z;
      const mesh = renderer.uploadMesh(createBoxMesh(w, h, d, [1, 1, 1], Math.max(1, Math.round(d / 8))));
      pushItem(staticRenderItems, mesh, textures.concreteWall, (wall.min.x + wall.max.x) * 0.5, h * 0.5, (wall.min.z + wall.max.z) * 0.5, {
        tint: [0.82, 0.84, 0.86, 1],
      });
    }
  }

  // 3. Perimeter walls (visual only: the bounds clamp keeps cars in), open where a road
  // leaves town: there a low road-closed barrier, and the road runs on to the horizon.
  const wallH = BOUNDARY_WALL_HEIGHT_M;
  const wallT = BOUNDARY_WALL_THICKNESS_M;
  const edge = halfExtent + wallT * 0.5;
  for (const side of ['north', 'south', 'west', 'east'] as const) {
    const alongX = side === 'north' || side === 'south';
    const fixed = side === 'north' || side === 'west' ? -edge : edge;
    const gaps = bake.groundBoundaryStubs
      .filter((x) => x.side === side)
      .map((x) => {
        // The road crosses the wall at a slant: the gap is wider by 1 / cos of the angle.
        const across = Math.max(Math.abs(alongX ? x.dirZ : x.dirX), LEAST_ACROSS);
        const half = (x.halfWidth + (x.freeway ? 1 : SIDEWALK_M + 1)) / across;
        const at = alongX ? x.edgeX : x.edgeZ;
        return [at - half, at + half] as [number, number];
      });
    for (const [a, b] of wallRuns(-halfExtent - wallT, halfExtent + wallT, gaps)) {
      const len = b - a;
      if (len < 0.5) continue;
      const mesh = renderer.uploadMesh(
        // The texture repeats as often per metre as it did on a whole side.
        alongX
          ? createBoxMesh(len, wallH, wallT, [0.9, 0.92, 0.95], (36 * len) / (mapSize + wallT))
          : createBoxMesh(wallT, wallH, len, [0.9, 0.92, 0.95], (36 * len) / (mapSize + wallT)),
      );
      const mid = (a + b) * 0.5;
      pushItem(staticRenderItems, mesh, textures.concreteWall, alongX ? mid : fixed, wallH * 0.5, alongX ? fixed : mid, { boundingScale: 1.5 });
    }
    const gates = bake.edgeExits.flatMap((x) => {
      const gate = x.side === side ? gatesOut.get(x.node) : undefined;
      const at = gate && (alongX ? gate.x : gate.z);
      return gate && at !== undefined ? [[at + gate.from, at + gate.to] as [number, number]] : [];
    });
    for (const [a, b] of mergeRuns(gaps).flatMap(([from, to]) => wallRuns(from, to, gates))) {
      const len = Math.min(b, halfExtent + wallT) - Math.max(a, -halfExtent - wallT);
      if (len < 0.5) continue;
      const mesh = renderer.uploadMesh(
        alongX
          ? createBoxMesh(len, EXIT_BARRIER_HEIGHT_M, 0.6, [1, 1, 1], Math.max(1, len / 2.5))
          : createBoxMesh(0.6, EXIT_BARRIER_HEIGHT_M, len, [1, 1, 1], Math.max(1, len / 2.5)),
      );
      const mid = (Math.max(a, -halfExtent - wallT) + Math.min(b, halfExtent + wallT)) * 0.5;
      const line = side === 'north' || side === 'west' ? -halfExtent - EXIT_BARRIER_OUT_M : halfExtent + EXIT_BARRIER_OUT_M;
      pushItem(staticRenderItems, mesh, textures.rampHazard, alongX ? mid : line, EXIT_BARRIER_HEIGHT_M * 0.5, alongX ? line : mid, { boundingScale: 1.3 });
    }
  }
  // Open clipmap terrain rings & distant horizon skyline vista fading into fog.
  pushItem(staticRenderItems, renderer.uploadMesh(clipmaps.mid), textures.grassPark, 0, -0.06, 0, {
    boundingY: 0,
    boundingScale: 2.0,
    castShadow: false,
  });
  pushItem(staticRenderItems, renderer.uploadMesh(clipmaps.outer), textures.grassPark, 0, -0.18, 0, {
    boundingY: 0,
    boundingScale: 2.0,
    castShadow: false,
    noDistanceCull: true,
  });
  pushItem(staticRenderItems, renderer.uploadMesh(buildHorizonSkylineMesh(halfExtent, OUTSKIRTS_M)), textures.concreteWall, 0, 0, 0, {
    boundingY: 20,
    boundingScale: 1.5,
    castShadow: false,
    noDistanceCull: true,
    tint: [0.76, 0.8, 0.88, 1],
  });


  yield at('dressing', 0.05);
  // 4. Sidewalks, plazas and lawns.
  for (const r of bake.pavedRects) {
    const w = r.x1 - r.x0;
    const d = r.z1 - r.z0;
    const mesh = renderer.uploadMesh(createPlaneMesh(w, d, Math.round(w / 6), Math.round(d / 6), [1, 1, 1]));
    pushItem(staticRenderItems, mesh, textures.sidewalkTile, (r.x0 + r.x1) * 0.5, 0.035, (r.z0 + r.z1) * 0.5, { boundingY: 0, castShadow: false });
  }
  for (const l of bake.lawns) {
    const w = l.x1 - l.x0;
    const d = l.z1 - l.z0;
    const mesh = renderer.uploadMesh(createPlaneMesh(w, d, w / GRASS_TILE_M, d / GRASS_TILE_M, [1, 1, 1]));
    pushItem(staticRenderItems, mesh, textures.grassPark, (l.x0 + l.x1) * 0.5, 0.03, (l.z0 + l.z1) * 0.5, { boundingY: 0, boundingScale: 1.4, castShadow: false });
  }

  // Ground and water of any shape, under the roads: parks, then paving, then water (a lake in a park).
  const flat = (areas: readonly AreaPolygon[], texture: WebGLTexture, tileM: number, y: number) => {
    for (const a of areas) {
      const cx = (a.minX + a.maxX) * 0.5;
      const cz = (a.minZ + a.maxZ) * 0.5;
      const local = a.points.map(([x, z]): [number, number] => [x - cx, z - cz]);
      const mesh = renderer.uploadMesh(createFlatMesh(local, triangulate(a.points), tileM, [cx, cz]));
      pushItem(staticRenderItems, mesh, texture, cx, y, cz, { boundingY: 0, boundingScale: 1.1, castShadow: false });
    }
  };
  flat(bake.grassPolys.areas, textures.grassPark, GRASS_TILE_M, 0.006);
  flat(bake.pavedPolys.areas, textures.sidewalkTile, 6, 0.011);
  flat(bake.water.areas, textures.waterRiver, 24, 0.016);

  yield at('dressing', 0.1);
  // 5. Buildings, landmarks, ramps, circuit barriers, storefront awnings and neon signs.
  const neonSigns: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; tint: RGBA }> = [];
  const awnings: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; tint: RGBA }> = [];
  let streamingDirector: CityStreamingDirector | undefined;
  if (options.streaming) {
    streamingDirector = new CityStreamingDirector(renderer, textures, bake, options.mipStreamer);
    const director = streamingDirector;
    options.own?.(() => director.dispose());
    yield* director.warmRadiusSteps(options.initialFocus ?? { x: 0, y: 0, z: 0 }, 360);
    yield at('dressing', 0.15);
    for (const piece of bake.pieces) {
      if (piece.circuitOnly) {
        addPiece(renderer, textures, piece, circuitRenderItems, neonSigns, awnings);
      } else {
        collectBuildingDecor(piece, neonSigns, awnings);
      }
    }
  } else {
    for (const piece of bake.pieces) {
      addPiece(renderer, textures, piece, piece.circuitOnly ? circuitRenderItems : staticRenderItems, neonSigns, awnings);
    }
  }
  yield at('dressing', 0.2);
  const neonSignBatch = renderer.createInstancedBatch(
    renderer.uploadMesh(createBoxMesh(1, 1, 1, [1, 1, 1])),
    textures.white,
    Math.max(1, neonSigns.length),
  );
  neonSignBatch.castShadow = false;
  neonSignBatch.emissive = 0.85;
  {
    const q = quat.identity();
    const p = vec3.create();
    const s = vec3.create();
    const signMat = mat4.create();
    for (let i = 0; i < neonSigns.length; i++) {
      const ns = neonSigns[i];
      quat.fromEulerYXZ(q, ns.yaw, 0, 0);
      vec3.set(p, ns.x, ns.y, ns.z);
      vec3.set(s, ns.sx, ns.sy, ns.sz);
      mat4.fromPositionQuatScale(signMat, p, q, s);
      renderer.setInstanceTransform(neonSignBatch, i, signMat, ns.tint);
    }
    renderer.uploadInCells(neonSignBatch, neonSigns.length);
  }

  // Street-level storefront awnings along commercial & mid-rise buildings.
  const awningBatch = renderer.createInstancedBatch(
    renderer.uploadMesh(createBoxMesh(1, 1, 1, [1, 1, 1])),
    textures.white,
    Math.max(1, awnings.length),
  );
  {
    const q = quat.identity();
    const p = vec3.create();
    const s = vec3.create();
    const m = mat4.create();
    let ai = 0;
    for (let i = 0; i < awnings.length; i++) {
      const aw = awnings[i];
      // Skip if the awning would overhang into a roadway.
      if (sim.getSurfaceAt(aw.x, aw.z) === 'asphalt') continue;
      quat.fromEulerYXZ(q, aw.yaw, 0.14, 0);
      vec3.set(p, aw.x, aw.y, aw.z);
      vec3.set(s, aw.sx, aw.sy, aw.sz);
      mat4.fromPositionQuatScale(m, p, q, s);
      renderer.setInstanceTransform(awningBatch, ai++, m, aw.tint);
    }
    renderer.uploadInCells(awningBatch, ai);
  }

  yield at('dressing', 0.3);
  // 6. Fixed bridge decks.
  /** Both side rails of a bridge lying along x, seen from its middle: `y` is their foot. */
  const sideRails = (lengthM: number, widthM: number, y: number) => {
    const rail = createBoxMesh(lengthM, BRIDGE_RAIL_HEIGHT_M, BRIDGE_RAIL_IN_M, [1, 1, 1], Math.max(1, Math.round(lengthM / 4)));
    const off = (widthM - BRIDGE_RAIL_IN_M) * 0.5;
    return renderer.uploadMesh(mergePlacedMeshes([-off, off].map((z) => ({ mesh: rail, x: 0, y: y + BRIDGE_RAIL_HEIGHT_M * 0.5, z }))));
  };
  for (const b of bake.bridges) {
    const mesh = renderer.uploadMesh(createBoxMesh(b.lengthM, 0.6, b.widthM, [1, 1, 1], 4));
    pushItem(staticRenderItems, mesh, textures.bridgeDeck, b.x, 0.3, b.z);
    pushItem(staticRenderItems, sideRails(b.lengthM, b.widthM, 0.3), textures.concreteWall, b.x, 0.3, b.z);
  }

  // 7. Drawbridge leaves (posed every frame in updateDynamicWorld).
  const leaves: { west: RenderItem[]; east: RenderItem[] } | null = bake.drawbridge
    ? (() => {
        const { x, z, halfSpan, width } = bake.drawbridge;
        const leafMesh = renderer.uploadMesh(createBoxMesh(halfSpan, 0.65, width, [1, 1, 1], 3));
        const railMesh = sideRails(halfSpan, width, 0.325);
        const opts = { boundingY: 2, boundingScale: 1.4 };
        const leafAt = (cx: number) => [
          pushItem(staticRenderItems, leafMesh, textures.bridgeDeck, cx, 0.35, z, opts),
          pushItem(staticRenderItems, railMesh, textures.concreteWall, cx, 0.35, z, opts),
        ];
        return { west: leafAt(x - halfSpan * 0.5), east: leafAt(x + halfSpan * 0.5) };
      })()
    : null;
  const leafQ = quat.identity();
  const leafPos = vec3.create();

  // 8. Elevated rail loop and its train.
  const { transit } = bake;
  const trainCars: RenderItem[] = [];
  if (transit) {
    const { minX, maxX, minZ, maxZ, heightM: elY } = transit;
    const spanX = maxX - minX;
    const spanZ = maxZ - minZ;
    const girderEW = renderer.uploadMesh(createBoxMesh(spanX + 4, 0.9, 3.6, [0.36, 0.4, 0.46], 18));
    const girderNS = renderer.uploadMesh(createBoxMesh(3.6, 0.9, spanZ + 4, [0.36, 0.4, 0.46], 18));
    const girderOpts = { tint: [0.85, 0.9, 0.95, 1] as RGBA, boundingScale: 1.5 };
    pushItem(staticRenderItems, girderEW, textures.concreteWall, (minX + maxX) * 0.5, elY, minZ, girderOpts);
    pushItem(staticRenderItems, girderEW, textures.concreteWall, (minX + maxX) * 0.5, elY, maxZ, girderOpts);
    pushItem(staticRenderItems, girderNS, textures.concreteWall, minX, elY, (minZ + maxZ) * 0.5, girderOpts);
    pushItem(staticRenderItems, girderNS, textures.concreteWall, maxX, elY, (minZ + maxZ) * 0.5, girderOpts);
    const pillarMesh = renderer.uploadMesh(createBoxMesh(1.3, elY - 0.3, 1.3, [0.32, 0.36, 0.42], 2));
    for (const [px, pz] of transit.pillars) {
      pushItem(staticRenderItems, pillarMesh, textures.concreteWall, px, (elY - 0.3) * 0.5, pz, {
        tint: [0.82, 0.86, 0.92, 1],
        boundingY: elY * 0.5,
      });
    }
    const trainCarMesh = renderer.uploadMesh(createElevatedTrainCarMesh());
    for (let c = 0; c < transit.train.cars; c++) {
      const car = pushItem(staticRenderItems, trainCarMesh, textures.white, minX, elY + 0.55, minZ, {
        boundingY: elY + 1.5,
        boundingScale: 1.4,
      });
      car.reflectStrength = 0.25;
      trainCars.push(car);
    }
  }

  yield at('dressing', 0.35);
  // 9. Instanced breakable props.
  const crateMesh = renderer.uploadMesh(createBoxMesh(1.3, 1.3, 1.3, [1, 1, 1], 1));
  const barrelMesh = renderer.uploadMesh(createCylinderMesh(0.52, 0.52, 1.35, 10, [1, 1, 1]));
  const poleMesh = renderer.uploadMesh(createCylinderMesh(0.14, 0.22, 4.4, 8, [0.95, 0.78, 0.16]));
  const hydrantMesh = renderer.uploadMesh(createCylinderMesh(0.28, 0.34, 1.05, 8, [1, 1, 1]));

  // Red and white blocks on a wide foot, 1.6 m across and 0.96 m high like its prefab.
  const barrierMesh = renderer.uploadMesh(
    mergePlacedMeshes([
      { mesh: createBoxMesh(1.6, 0.24, 0.5, [0.86, 0.87, 0.88]), x: 0, y: -0.36, z: 0 },
      ...[-0.6, -0.2, 0.2, 0.6].map((x, i) => ({ mesh: createBoxMesh(0.4, 0.72, 0.22, i % 2 ? [0.93, 0.94, 0.95] : [0.8, 0.12, 0.1]), x, y: 0.12, z: 0 })),
    ]),
  );

  const coneMesh = renderer.uploadMesh(
    mergePlacedMeshes([
      { mesh: createBoxMesh(0.44, 0.06, 0.44, [0.12, 0.12, 0.13]), x: 0, y: -0.35, z: 0 },
      { mesh: createCylinderMesh(0.1, 0.17, 0.3, 8, [0.95, 0.36, 0.06]), x: 0, y: -0.17, z: 0 },
      { mesh: createCylinderMesh(0.07, 0.1, 0.16, 8, [0.95, 0.95, 0.95]), x: 0, y: 0.06, z: 0 },
      { mesh: createCylinderMesh(0.03, 0.07, 0.24, 8, [0.95, 0.36, 0.06]), x: 0, y: 0.26, z: 0 },
    ]),
  );

  const seeds = bake.props;
  const { props } = sim;

  const countOf = (kind: (typeof seeds)[number]['kind']) => Math.max(1, seeds.filter((p) => p.kind === kind).length);
  const crateBatch = renderer.createInstancedBatch(crateMesh, textures.crateWood, countOf('crate'));
  const barrelBatch = renderer.createInstancedBatch(barrelMesh, textures.barrelStripe, countOf('barrel'));
  const poleBatch = renderer.createInstancedBatch(poleMesh, textures.white, countOf('pole'));
  const hydrantBatch = renderer.createInstancedBatch(hydrantMesh, textures.hydrantRed, countOf('hydrant'));
  const barrierBatch = renderer.createInstancedBatch(barrierMesh, textures.white, props.filter((p) => p.kind === 'barrier').length);
  const coneBatch = renderer.createInstancedBatch(coneMesh, textures.white, props.filter((p) => p.kind === 'cone').length);

  const tmpPos = vec3.create();
  const tmpRot = quat.identity();
  const tmpScale = vec3.create(1, 1, 1);
  const tmpMat = mat4.create();

  const updatePropInstances = (alpha: number): void => {
    let ci = 0;
    let bi = 0;
    let pi = 0;
    let hi = 0;
    let ri = 0;
    let ni = 0;
    for (let i = 0; i < props.length; i++) {
      const p = props[i];
      if (p.stored) continue;
      vec3.lerp(tmpPos, p.prevPosition, p.position, alpha);
      quat.slerp(tmpRot, p.prevRotation, p.rotation, alpha);
      mat4.fromPositionQuatScale(tmpMat, tmpPos, tmpRot, tmpScale);
      if (p.kind === 'crate') renderer.setInstanceTransform(crateBatch, ci++, tmpMat, p.tint);
      else if (p.kind === 'barrel') renderer.setInstanceTransform(barrelBatch, bi++, tmpMat, p.tint);
      else if (p.kind === 'pole') renderer.setInstanceTransform(poleBatch, pi++, tmpMat, p.tint);
      else if (p.kind === 'hydrant') renderer.setInstanceTransform(hydrantBatch, hi++, tmpMat, p.tint);
      else if (p.kind === 'cone') renderer.setInstanceTransform(coneBatch, ni++, tmpMat, p.tint);
      else renderer.setInstanceTransform(barrierBatch, ri++, tmpMat, p.tint);
    }
    renderer.uploadInstancedBatch(crateBatch, ci);
    renderer.uploadInstancedBatch(barrelBatch, bi);
    renderer.uploadInstancedBatch(poleBatch, pi);
    renderer.uploadInstancedBatch(hydrantBatch, hi);
    renderer.uploadInstancedBatch(barrierBatch, ri);
    renderer.uploadInstancedBatch(coneBatch, ni);
  };
  updatePropInstances(1);

  yield at('dressing', 0.45);
  // 10. Traffic signals.
  const raised = new RaisedRoadIndex(bake);
  const signals = new SignalLights(renderer, textures.white, bake.signalHeads, raised);

  yield at('dressing', 0.55);
  // 11. Continental crosswalks (zebra stripes + approaching lane stop bars) over every paved road leg.
  const markings: Array<{ x: number; y?: number; z: number; sx: number; sz: number; yaw: number }> = [];
  for (const { node, span, halfWidth } of bake.roadGraph.crosswalks ?? []) {
    const len = Math.hypot(span.b.x - span.a.x, span.b.z - span.a.z) || 1;
    const ux = (span.b.x - span.a.x) / len;
    const uz = (span.b.z - span.a.z) / len;
    const yaw = Math.atan2(-uz, ux);
    const cx = (span.a.x + span.b.x) * 0.5;
    const cz = (span.a.z + span.b.z) * 0.5;
    const stripes = halfWidth === undefined ? ZEBRA_STRIPES_HALF : Math.floor((halfWidth - ZEBRA_STRIPE_WIDTH_M * 0.5) / ZEBRA_STRIPE_PITCH_M);
    for (let k = -stripes; k <= stripes; k++) {
      const off = k * ZEBRA_STRIPE_PITCH_M;
      markings.push({ x: cx + ux * off, z: cz + uz * off, sx: ZEBRA_STRIPE_WIDTH_M, sz: CROSSWALK_WIDTH_M, yaw });
    }
    // Streets with widths of their own have their stop lines apart, below.
    if (halfWidth !== undefined) continue;
    // White stop bar 3.2m ahead of the crosswalk across the approaching right-hand lane.
    const awayX = cx - node.x;
    const awayZ = cz - node.z;
    const awayLen = Math.hypot(awayX, awayZ) || 1;
    const ax = awayX / awayLen;
    const az = awayZ / awayLen;
    // Right-hand side for traffic heading (-ax, -az) toward the junction is (+az, -ax).
    const barX = cx + ax * 3.2 + az * 4.6;
    const barZ = cz + az * 3.2 - ax * 4.6;
    markings.push({ x: barX, z: barZ, sx: 8.6, sz: 0.58, yaw: Math.atan2(-ax, az) });
  }
  for (const { a, b, y } of bake.roadGraph.stopLines ?? []) {
    markings.push({ x: (a.x + b.x) * 0.5, y, z: (a.z + b.z) * 0.5, sx: Math.hypot(b.x - a.x, b.z - a.z), sz: STOP_LINE_HALF_M * 2, yaw: Math.atan2(a.z - b.z, b.x - a.x) });
  }
  const stripeRot = quat.identity();
  const markPos = vec3.create();
  const markSize = vec3.create();
  const crosswalkBatch = renderer.createInstancedBatch(
    renderer.uploadMesh(createBoxMesh(1, 1, 1, [1, 1, 1])),
    textures.white,
    Math.max(1, markings.length),
  );
  crosswalkBatch.castShadow = false;
  markings.forEach((st, i) => {
    vec3.set(markPos, st.x, 0.056 + (st.y ?? 0), st.z);
    vec3.set(markSize, st.sx, 0.012, st.sz);
    quat.fromEulerYXZ(stripeRot, st.yaw, 0, 0);
    mat4.fromPositionQuatScale(tmpMat, markPos, stripeRot, markSize);
    renderer.setInstanceTransform(crosswalkBatch, i, tmpMat, ZEBRA_TINT);
  });
  renderer.uploadInCells(crosswalkBatch, markings.length);

  // Street lamps (roadmap 4.2): a post with an arm, and a head that glows after dark.
  yield at('dressing', 0.65);
  const streetLamps = yield* streetLampSteps(bake, sim);
  const lampPostMesh = renderer.uploadMesh(
    mergePlacedMeshes([
      { mesh: createBoxMesh(0.24, LAMP_HEIGHT_M, 0.24, [0.32, 0.34, 0.38]), x: 0, y: LAMP_HEIGHT_M * 0.5, z: 0 },
      { mesh: createBoxMesh(0.14, 0.14, LAMP_ARM_M + 0.2, [0.32, 0.34, 0.38]), x: 0, y: LAMP_HEIGHT_M + 0.15, z: -(LAMP_ARM_M * 0.5) },
    ]),
  );
  const lampHeadMesh = renderer.uploadMesh(createBoxMesh(0.5, 0.16, 0.8, [1, 0.86, 0.6]));
  const lampPostBatch = renderer.createInstancedBatch(lampPostMesh, textures.white, Math.max(1, streetLamps.length));
  const lampHeadBatch = renderer.createInstancedBatch(lampHeadMesh, textures.white, Math.max(1, streetLamps.length));
  lampHeadBatch.castShadow = false;
  {
    const q = quat.identity();
    const p = vec3.create();
    const one = vec3.create(1, 1, 1);
    const LAMP_TINT: RGBA = [1, 1, 1, 1];
    streetLamps.forEach((l, i) => {
      quat.fromEulerYXZ(q, l.yawRad, 0, 0);
      vec3.set(p, l.x, l.y, l.z);
      mat4.fromPositionQuatScale(tmpMat, p, q, one);
      renderer.setInstanceTransform(lampPostBatch, i, tmpMat, LAMP_TINT);
      vec3.set(p, l.headX, l.headY + 0.05, l.headZ);
      mat4.fromPositionQuatScale(tmpMat, p, q, one);
      renderer.setInstanceTransform(lampHeadBatch, i, tmpMat, LAMP_TINT);
    });
    renderer.uploadInCells(lampPostBatch, streetLamps.length);
    renderer.uploadInCells(lampHeadBatch, streetLamps.length);
  }

  yield at('dressing', 0.7);
  // 12. By-district street dressing: palms / canopy trees, sidewalk benches & downtown kerb grates.
  const isLA = bake.levelId === 'midtown';
  const walls = wallGrid(bake);
  const trees = placeStreetTrees(bake, sim.getSurfaceAt, walls, raised);
  yield at('dressing', 0.8);
  const benchSpots: Array<{ x: number; z: number; yaw: number }> = [];
  const grateSpots: Array<{ x: number; z: number; yaw: number }> = [];

  for (let si = 0; si < bake.sidewalkEdges.length; si++) {
    const e = bake.sidewalkEdges[si];
    const A = roadNodes[e.a];
    const B = roadNodes[e.b];
    if (!A || !B || (A.y ?? 0) > 0.3 || (B.y ?? 0) > 0.3) continue;
    const dx = B.x - A.x;
    const dz = B.z - A.z;
    const len = Math.hypot(dx, dz);
    if (len < 34) continue;
    const ux = dx / len;
    const uz = dz / len;
    const yaw = Math.atan2(dx, dz);
    const curbOff = Math.max(2.5, e.halfWidth - 1.1);
    const side = si % 2 === 0 ? 1 : -1;
    const nx = -uz * curbOff * side;
    const nz = ux * curbOff * side;

    // Sidewalk benches on wide streets & commercial blocks
    if (e.halfWidth >= 8.5 && si % 2 === 0 && len >= 44) {
      const bx = A.x + ux * (len * 0.5) - nx * 0.9;
      const bz = A.z + uz * (len * 0.5) - nz * 0.9;
      if (sim.getSurfaceAt(bx, bz) === 'sidewalk' && !inBox(walls, bx, bz, 0.9)) {
        benchSpots.push({ x: bx, z: bz, yaw: yaw + (side > 0 ? Math.PI * 0.5 : -Math.PI * 0.5) });
      }
    }

    // Subtle damp kerb grates in dense blocks
    if (si % 3 === 0 && len >= 38) {
      const gx = A.x + ux * (len * 0.35) + (-uz) * (e.halfWidth - SIDEWALK_M - 0.8) * side;
      const gz = A.z + uz * (len * 0.35) + ux * (e.halfWidth - SIDEWALK_M - 0.8) * side;
      if (sim.getSurfaceAt(gx, gz) === 'asphalt') {
        grateSpots.push({ x: gx, z: gz, yaw });
      }
    }
  }

  // One-way roads: arrows in the lanes, and signs where they meet other roads.
  yield at('dressing', 0.82);
  const oneWayBatches: InstancedMeshBatch[] = [];
  {
    const batchOf = <T>(mesh: MeshData, items: readonly T[], place: (item: T) => void): void => {
      const batch = renderer.createInstancedBatch(renderer.uploadMesh(mesh), textures.white, Math.max(1, items.length));
      batch.castShadow = false;
      items.forEach((item, i) => {
        place(item);
        mat4.fromPositionQuatScale(tmpMat, signPos, signTurn, unit);
        renderer.setInstanceTransform(batch, i, tmpMat, [1, 1, 1, 1]);
      });
      renderer.uploadInCells(batch, items.length);
      oneWayBatches.push(batch);
    };
    const signTurn = quat.identity();
    const signPos = vec3.create();
    const unit = vec3.create(1, 1, 1);
    batchOf(createArrowMesh(ARROW_LENGTH_M, 1.3), oneWayArrows(bake, sim), (a) => {
      quat.fromEulerYXZ(signTurn, a.yawRad, a.pitchRad, 0);
      vec3.set(signPos, a.x, a.y + ARROW_Y, a.z);
    });
    yield at('dressing', 0.84);
    const signs = oneWaySigns(bake, sim, walls, raised, [
      ...streetLamps.map((l) => ({ x: l.x, z: l.z, clearM: 1.2 })),
      ...bake.signalHeads.map((h) => ({ x: h.x, z: h.z, clearM: 1.5 })),
      ...trees.map((t) => ({ x: t.x, z: t.z, clearM: 2 })),
      ...benchSpots.map((b) => ({ x: b.x, z: b.z, clearM: 1.8 })),
    ]);
    for (const [kind, mesh] of [
      ['oneWay', createOneWaySignMesh(SIGN_HEIGHT_M, SIGN_HALF_M)],
      ['noEntry', createNoEntrySignMesh(SIGN_HEIGHT_M, SIGN_HALF_M)],
    ] as const) {
      batchOf(mesh, signs.filter((s) => s.kind === kind), (s) => {
        quat.fromEulerYXZ(signTurn, s.yawRad, 0, 0);
        vec3.set(signPos, s.x, 0, s.z);
      });
    }
  }

  yield at('dressing', 0.85);
  const palmMesh = renderer.uploadMesh(
    mergePlacedMeshes([
      { mesh: createCylinderMesh(0.18, 0.3, 8.2, 6, [0.46, 0.36, 0.25]), x: 0, y: 4.1, z: 0 },
      { mesh: createBoxMesh(4.8, 0.22, 0.72, [0.3, 0.55, 0.22]), x: 0, y: 8.1, z: 0, yaw: 0.2 },
      { mesh: createBoxMesh(4.8, 0.22, 0.72, [0.32, 0.58, 0.24]), x: 0, y: 8.2, z: 0, yaw: 1.25 },
      { mesh: createBoxMesh(4.6, 0.22, 0.72, [0.28, 0.52, 0.2]), x: 0, y: 8.15, z: 0, yaw: 2.3 },
      { mesh: createBoxMesh(3.4, 0.35, 3.4, [0.34, 0.6, 0.25]), x: 0, y: 8.35, z: 0, yaw: 0.7 },
    ]),
  );
  const canopyMesh = renderer.uploadMesh(
    mergePlacedMeshes([
      { mesh: createCylinderMesh(0.22, 0.32, 3.6, 6, [0.42, 0.32, 0.22]), x: 0, y: 1.8, z: 0 },
      { mesh: createCylinderMesh(1.4, 2.2, 2.8, 7, [0.24, 0.48, 0.22]), x: 0, y: 4.4, z: 0 },
      { mesh: createCylinderMesh(0.8, 1.6, 1.9, 7, [0.28, 0.54, 0.24]), x: 0, y: 6.1, z: 0 },
    ]),
  );
  const palms = trees.filter((t) => t.palm);
  const canopies = trees.filter((t) => !t.palm);
  const tintOf = ({ palm, seed }: StreetTree): RGBA =>
    palm ? [0.95 + (seed % 3) * 0.04, 0.98, 0.9, 1] : isLA ? [0.92, 0.98, 0.88, 1] : seed % 4 === 0 ? [1.05, 0.82, 0.45, 1] : [0.85, 0.95, 0.85, 1];
  const palmBatch = renderer.createInstancedBatch(palmMesh, textures.white, Math.max(1, palms.length));
  const canopyBatch = renderer.createInstancedBatch(canopyMesh, textures.white, Math.max(1, canopies.length));
  {
    const q = quat.identity();
    const p = vec3.create();
    const s = vec3.create();
    const m = mat4.create();
    palms.forEach((t, i) => {
      quat.fromEulerYXZ(q, t.yaw, 0, 0);
      vec3.set(p, t.x, 0, t.z);
      vec3.set(s, t.scale, t.scale, t.scale);
      mat4.fromPositionQuatScale(m, p, q, s);
      renderer.setInstanceTransform(palmBatch, i, m, tintOf(t));
    });
    renderer.uploadInCells(palmBatch, palms.length);
    canopies.forEach((t, i) => {
      quat.fromEulerYXZ(q, t.yaw, 0, 0);
      vec3.set(p, t.x, 0, t.z);
      vec3.set(s, t.scale, t.scale, t.scale);
      mat4.fromPositionQuatScale(m, p, q, s);
      renderer.setInstanceTransform(canopyBatch, i, m, tintOf(t));
    });
    renderer.uploadInCells(canopyBatch, canopies.length);
  }

  yield at('dressing', 0.9);
  const benchMesh = renderer.uploadMesh(
    mergePlacedMeshes([
      { mesh: createBoxMesh(1.8, 0.08, 0.52, [0.56, 0.36, 0.2]), x: 0, y: 0.44, z: 0 },
      { mesh: createBoxMesh(1.8, 0.42, 0.08, [0.52, 0.33, 0.18]), x: 0, y: 0.72, z: -0.22 },
      { mesh: createBoxMesh(0.1, 0.44, 0.5, [0.16, 0.18, 0.2]), x: -0.78, y: 0.22, z: 0 },
      { mesh: createBoxMesh(0.1, 0.44, 0.5, [0.16, 0.18, 0.2]), x: 0.78, y: 0.22, z: 0 },
    ]),
  );
  const benchBatch = renderer.createInstancedBatch(benchMesh, textures.white, Math.max(1, benchSpots.length));
  {
    const q = quat.identity();
    const p = vec3.create();
    const one = vec3.create(1, 1, 1);
    const m = mat4.create();
    const bTint: RGBA = [1, 1, 1, 1];
    benchSpots.forEach((b, i) => {
      quat.fromEulerYXZ(q, b.yaw, 0, 0);
      vec3.set(p, b.x, 0, b.z);
      mat4.fromPositionQuatScale(m, p, q, one);
      renderer.setInstanceTransform(benchBatch, i, m, bTint);
    });
    renderer.uploadInCells(benchBatch, benchSpots.length);
  }

  const grateBatch = renderer.createInstancedBatch(
    renderer.uploadMesh(createBoxMesh(1.25, 0.015, 0.85, [1, 1, 1])),
    textures.white,
    Math.max(1, grateSpots.length),
  );
  grateBatch.castShadow = false;
  {
    const q = quat.identity();
    const p = vec3.create();
    const one = vec3.create(1, 1, 1);
    const m = mat4.create();
    const gTint: RGBA = [0.42, 0.48, 0.56, 0.6];
    grateSpots.forEach((g, i) => {
      quat.fromEulerYXZ(q, g.yaw, 0, 0);
      vec3.set(p, g.x, 0.052, g.z);
      mat4.fromPositionQuatScale(m, p, q, one);
      renderer.setInstanceTransform(grateBatch, i, m, gTint);
    });
    renderer.uploadInCells(grateBatch, grateSpots.length);
  }

  const carQ = quat.identity();
  const carPos = vec3.create();

  const updateVisuals = (elapsedTime: number, eye?: Readonly<Vec3>): void => {
    signals.update(elapsedTime, eye);
    // 1. Drawbridge leaves, at the angle the sim set.
    const { drawbridge } = bake;
    if (drawbridge && leaves) {
      const angle = sim.drawbridgeAngleRad;
      const { x, z, halfSpan: leafLength } = drawbridge;
      const halfLeaf = leafLength * 0.5;
      const cosA = Math.cos(angle);
      const cy = 0.25 + halfLeaf * Math.sin(angle);
      const wCx = x - leafLength + halfLeaf * cosA;
      quat.fromAxisAngle(leafQ, LEAF_AXIS, angle);
      vec3.set(leafPos, wCx, cy, z);
      for (const item of leaves.west) {
        mat4.fromPositionQuatScale(item.worldMatrix, leafPos, leafQ, LEAF_SCALE);
        vec3.set(item.boundingCenter, wCx, cy, z);
      }

      const eCx = x + leafLength - halfLeaf * cosA;
      quat.fromAxisAngle(leafQ, LEAF_AXIS, -angle);
      vec3.set(leafPos, eCx, cy, z);
      for (const item of leaves.east) {
        mat4.fromPositionQuatScale(item.worldMatrix, leafPos, leafQ, LEAF_SCALE);
        vec3.set(item.boundingCenter, eCx, cy, z);
      }
    }

    // 2. Elevated train.
    if (transit) {
      const trainDist = elapsedTime * transit.train.speedMs;
      for (let c = 0; c < trainCars.length; c++) {
        const pose = trainLoopPoint(transit, trainDist - c * transit.train.carSpacingM);
        quat.fromEulerYXZ(carQ, pose.yawRad, 0, 0);
        vec3.set(carPos, pose.x, transit.heightM + 0.55, pose.z);
        mat4.fromPositionQuatScale(trainCars[c].worldMatrix, carPos, carQ, LEAF_SCALE);
        vec3.set(trainCars[c].boundingCenter, pose.x, transit.heightM + 1.5, pose.z);
      }
    }
  };

  const visuals = {
    staticRenderItems,
    streamedRenderItems,
    circuitRenderItems,
    crateBatch,
    barrelBatch,
    poleBatch,
    hydrantBatch,
    signals,
    crosswalkBatch,
    streetLamps,
    lampPostBatch,
    lampHeadBatch,
    batches: [
      crateBatch,
      barrelBatch,
      poleBatch,
      hydrantBatch,
      barrierBatch,
      coneBatch,
      ...signals.batches,
      crosswalkBatch,
      lampPostBatch,
      lampHeadBatch,
      neonSignBatch,
      awningBatch,
      palmBatch,
      canopyBatch,
      benchBatch,
      grateBatch,
      ...oneWayBatches,
    ],
    mapLayout: mapColors
      ? {
          ...bake.mapLayout,
          blocks: bake.mapLayout.blocks.map((b) => ({ ...b, color: (b.material && mapColors[b.material]) || b.color })),
          areas: bake.mapLayout.areas.map((a) => ({ ...a, color: mapColors[a.material] || a.color })),
        }
      : bake.mapLayout,
    ...(streamingDirector
      ? {
          streamingDirector,
          updateStreaming: (
            playerPos: Readonly<Vec3>,
            playerVel: Readonly<Vec3>,
            playerFwd: Readonly<Vec3>,
            cameraPos: Readonly<Vec3>,
            useDither: boolean,
          ): void => {
            streamingDirector!.step(
              playerPos,
              playerVel,
              playerFwd,
              cameraPos,
              bake.roadGraph,
              useDither,
              streamedRenderItems,
            );
          },
          disposeVisuals: (): void => {
            streamingDirector!.dispose();
          },
        }
      : {}),
    exitGates: drawnGates,
    updateVisuals,
    updatePropInstances,
  };
  // The same object as the sim, so systems holding either see one city.
  const cityWorld: CityWorld = Object.assign(sim, visuals);
  yield at('dressing', 0.95);
  updateVisuals(0);
  if (streamingDirector) {
    const focus = options.initialFocus ?? { x: 0, y: 0, z: 0 };
    streamingDirector.step(focus, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, focus, bake.roadGraph, true, streamedRenderItems);
  }
  return cityWorld;
}

const NEON_PALETTE: readonly RGBA[] = [
  [0.2, 1.85, 2.25, 1],  // Electric Cyan
  [2.1, 0.3, 1.25, 1],   // Hot Magenta
  [2.25, 1.18, 0.18, 1], // Warm Amber
  [0.32, 2.0, 0.9, 1],   // Neon Mint
  [2.15, 0.42, 0.38, 1], // Diner Coral
];

const AWNING_PALETTE: readonly RGBA[] = [
  [0.58, 0.16, 0.22, 1], // Burgundy
  [0.16, 0.38, 0.28, 1], // Forest Green
  [0.16, 0.3, 0.5, 1],   // Navy
  [0.72, 0.48, 0.16, 1], // Ochre
  [0.26, 0.3, 0.38, 1],  // Charcoal Slate
];

function createBuildingMesh(w: number, h: number, d: number, uvScale: number, seed: number): MeshData {
  const parts: PlacedMesh[] = [];
  const trimCol: [number, number, number] = [0.3, 0.32, 0.36];
  const steelCol: [number, number, number] = [0.44, 0.48, 0.54];
  const darkCol: [number, number, number] = [0.22, 0.24, 0.28];

  const hasSetback = h >= 28 && w >= 12 && d >= 12;
  let topW = w;
  let topD = d;
  if (hasSetback) {
    const lowH = h * 0.68;
    const crownH = h - lowH;
    topW = w * 0.72;
    topD = d * 0.72;
    parts.push({ mesh: createBoxMesh(w, lowH, d, [1, 1, 1], uvScale), x: 0, y: lowH * 0.5, z: 0 });
    // Mid setback cornice ledge (uvScale 0 keeps alpha=1 so trim never lights like a window)
    parts.push({ mesh: createBoxMesh(w + 0.35, 0.55, d + 0.35, trimCol, 0), x: 0, y: lowH, z: 0 });
    parts.push({ mesh: createBoxMesh(topW, crownH, topD, [1, 1, 1], Math.max(2, Math.round(uvScale * 0.7))), x: 0, y: lowH + crownH * 0.5, z: 0 });
  } else {
    parts.push({ mesh: createBoxMesh(w, h, d, [1, 1, 1], uvScale), x: 0, y: h * 0.5, z: 0 });
  }

  // Lower podium retail cornice on taller mid-rise/towers
  if (h >= 12) {
    parts.push({ mesh: createBoxMesh(w + 0.35, 0.48, d + 0.35, trimCol, 0), x: 0, y: 3.9, z: 0 });
  }
  // Roof parapet rim
  parts.push({ mesh: createBoxMesh(topW + 0.35, 0.65, topD + 0.35, darkCol, 0), x: 0, y: h + 0.15, z: 0 });

  // Mechanical HVAC penthouse + spire on large rooftops
  if (topW >= 8 && topD >= 8) {
    const ox = ((seed % 3) - 1) * topW * 0.15;
    const oz = (((seed >> 2) % 3) - 1) * topD * 0.15;
    parts.push({
      mesh: createBoxMesh(Math.min(7, topW * 0.3), 2.1, Math.min(7, topD * 0.3), trimCol, 0),
      x: ox,
      y: h + 1.1,
      z: oz,
    });
    if (h >= 36 && seed % 3 === 0) {
      parts.push({ mesh: createBoxMesh(0.32, 6.2, 0.32, steelCol, 0), x: 0, y: h + 4.1, z: 0 });
    }
  }
  return mergePlacedMeshes(parts, 0, 0);
}

function collectBuildingDecor(
  piece: StaticPiece,
  neonSigns: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; tint: RGBA }>,
  awnings: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; tint: RGBA }>,
): void {
  const [w, h, d] = piece.size;
  const isFacade = FACADE_MATERIALS.has(piece.material);
  const isBuilding = isFacade && piece.builder === 'box' && h >= 7;
  if (!isBuilding || piece.circuitOnly || w < 6 || d < 6) return;
  const seed = Math.abs(Math.round(piece.x * 7.3 + piece.z * 13.7));
  const cy = Math.cos(piece.yawRad);
  const sy = Math.sin(piece.yawRad);
  const side = seed % 2 === 0 ? 1 : -1;
  const lz = side * (d * 0.5 + 0.25);
  if (seed % 2 === 0 || h >= 22) {
    const vertical = (seed >> 3) % 2 === 0;
    neonSigns.push({
      x: piece.x + lz * sy,
      y: piece.y + (vertical ? Math.min(8.5, h * 0.45) : 4.5),
      z: piece.z + lz * cy,
      sx: vertical ? 0.34 : Math.min(w * 0.48, 7.2),
      sy: vertical ? 3.8 : 0.85,
      sz: vertical ? 0.95 : 0.28,
      yaw: piece.yawRad,
      tint: NEON_PALETTE[seed % NEON_PALETTE.length],
    });
  }
  if (h <= 42 && seed % 3 !== 1) {
    const awLz = side * (d * 0.5 + 0.72);
    awnings.push({
      x: piece.x + awLz * sy,
      y: piece.y + 3.25,
      z: piece.z + awLz * cy,
      sx: Math.min(w * 0.56, 6.8),
      sy: 0.32,
      sz: 1.45,
      yaw: piece.yawRad,
      tint: AWNING_PALETTE[seed % AWNING_PALETTE.length],
    });
  }
}

function addPiece(
  renderer: WebGL2Renderer,
  textures: ProceduralTextureSet,
  piece: StaticPiece,
  list: RenderItem[],
  neonSigns: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; tint: RGBA }>,
  awnings: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; tint: RGBA }>,
): void {
  const [w, h, d] = piece.size;
  const texture = materialTexture(textures, piece.material);
  let mesh: GPUMesh;
  let y = piece.y;
  const isFacade = FACADE_MATERIALS.has(piece.material);
  const isBuilding = isFacade && piece.builder === 'box' && h >= 7;
  switch (piece.builder) {
    case 'ramp':
      mesh = renderer.uploadMesh(createRampMesh(w, h, d, [1, 1, 1]));
      break;
    case 'fountain':
      mesh = renderer.uploadMesh(createCylinderMesh(w * 0.5 - 0.3, w * 0.5 + 0.7, h, 14, [0.85, 0.87, 0.9]));
      y += h * 0.5;
      break;
    default: {
      if (isBuilding) {
        const uvScale = Math.max(2, Math.round(Math.max(w, h) / 10));
        const seed = Math.abs(Math.round(piece.x * 7.3 + piece.z * 13.7));
        mesh = renderer.uploadMesh(createBuildingMesh(w, h, d, uvScale, seed));
        collectBuildingDecor(piece, neonSigns, awnings);
      } else {
        const uvScale = isFacade ? Math.max(2, Math.round(Math.max(w, h) / 10)) : 4;
        mesh = renderer.uploadMesh(createBoxMesh(w, h, d, [1, 1, 1], uvScale));
        y += h * 0.5;
      }
    }
  }
  list.push({
    mesh,
    texture,
    worldMatrix: makeTransform(piece.x, y, piece.z, piece.yawRad),
    tint: piece.tint,
    boundingCenter: { x: piece.x, y: piece.y + h * 0.5, z: piece.z },
    boundingScale: 1.2,
    litWindows: isFacade,
  });
}

/** Merges overlapping [a, b] runs. */
export function mergeRuns(runs: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  const sorted = [...runs].sort((p, q) => p[0] - q[0]);
  const out: Array<[number, number]> = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** The parts of [from, to] the gaps leave: where a perimeter wall stands. */
export function wallRuns(from: number, to: number, gaps: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let at = from;
  for (const [a, b] of mergeRuns(gaps)) {
    if (b <= at || a >= to) continue;
    if (a > at) out.push([at, a]);
    at = Math.max(at, b);
  }
  if (at < to) out.push([at, to]);
  return out;
}
