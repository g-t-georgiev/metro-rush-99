import { Material } from '@metro/content';
import { mat4, Mat4, quat, vec3, Vec3 } from '@metro/sim/engine/math';
import {
  createBoxMesh,
  createCylinderMesh,
  createDeckMeshes,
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
import { quayWalls } from '@metro/sim/game/river';
import { AreaPolygon, triangulate } from '@metro/sim/game/areas';
import { SignalLight, signalLight } from '@metro/sim/game/trafficRules';
import { DECK_THICKNESS_M, PILLAR_HALF_M } from '@metro/sim/game/roadDecks';
import { SIDEWALK_M } from '@metro/sim/game/cityBake';
import { LAMP_ARM_M, LAMP_HEIGHT_M, placeStreetLamps, StreetLamp } from './streetLights';

/** Crash barriers along raised roads. */
const DECK_RAIL_HEIGHT_M = 0.9;
/** A bridge over water of any shape: its slab, and its road just above the roads that lead onto it. */
const WATER_BRIDGE_THICKNESS_M = 0.8;
const WATER_BRIDGE_Y = 0.045;
/** Road pieces are merged into one mesh per tile this size (drawn and culled together). */
const ROAD_TILE_M = 160;
/** Roads at any angle lie over sidewalks and lawns (0.035 and 0.03), so a block's paving can run under them. */
const PATH_ROAD_Y = 0.04;
/** Sidewalks beside path streets: over parks and plazas (0.006, 0.011), under water (0.016) and the road. */
const SIDEWALK_Y = 0.014;
const SIDEWALK_TILE_M = 6;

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
  circuitRenderItems: RenderItem[];
  crateBatch: InstancedMeshBatch;
  barrelBatch: InstancedMeshBatch;
  poleBatch: InstancedMeshBatch;
  hydrantBatch: InstancedMeshBatch;
  /** Traffic signal posts and lamps at every junction (lamps change with the cycle). */
  signalBatch: InstancedMeshBatch;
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
  /** Poses the signals, drawbridge leaves and train cars from the sim's state at `elapsedTime`. */
  updateVisuals: (elapsedTime: number) => void;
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
const SIGNAL_POST_TINT: RGBA = [0.22, 0.23, 0.25, 1];
const SIGNAL_HOUSING_TINT: RGBA = [0.1, 0.1, 0.11, 1];
/** Tints above 1 keep the lit lamp bright under dim lighting. */
const SIGNAL_LAMP_TINT: Record<SignalLight, RGBA> = {
  red: [3.2, 0.35, 0.3, 1],
  amber: [3.0, 1.9, 0.25, 1],
  green: [0.35, 2.8, 0.9, 1],
};
const SIGNAL_LAMP_Y: Record<SignalLight, number> = { red: 6.45, amber: 5.9, green: 5.35 };
/** Grass texture repeats every this many metres. */
const GRASS_TILE_M = 136 / 14;
/** Facade textures repeat about every 10 m; other materials four times across. */
const FACADE_MATERIALS: ReadonlySet<Material> = new Set(['glass', 'brick', 'limestone']);
const BOUNDARY_WALL_HEIGHT_M = 6.5;
const BOUNDARY_WALL_THICKNESS_M = 4;
/** The road-closed barrier where a road leaves town. */
const EXIT_BARRIER_HEIGHT_M = 1.1;
/** How far the ground and the roads out of town reach past the map edge (into the fog). */
const OUTSKIRTS_M = 700;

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
export function createCityWorld(
  renderer: WebGL2Renderer,
  textures: ProceduralTextureSet,
  sim: CitySim,
  mapColors?: Partial<Record<Material, string>>,
): CityWorld {
  const { bake } = sim;
  const { halfExtent, avenuesX, streetsZ } = bake;
  const staticRenderItems: RenderItem[] = [];
  const circuitRenderItems: RenderItem[] = [];
  const mapSize = halfExtent * 2;

  const pushItem = (
    list: RenderItem[],
    mesh: GPUMesh,
    texture: WebGLTexture,
    x: number,
    y: number,
    z: number,
    opts: { yawRad?: number; tint?: RGBA; boundingY?: number; boundingScale?: number; castShadow?: boolean } = {},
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
    list.push(item);
    return item;
  };

  // 1. Ground plane, and the avenues and streets over it.
  pushItem(staticRenderItems, renderer.uploadMesh(createPlaneMesh(mapSize, mapSize, 64, 64, [0.92, 0.94, 0.96])), textures.asphaltGrid, 0, 0, 0, {
    boundingScale: 2.0,
    castShadow: false,
  });
  const roadMesh = renderer.uploadMesh(createPlaneMesh(20, mapSize - 20, 1, 32, [1, 1, 1]));
  for (const ax of avenuesX) pushItem(staticRenderItems, roadMesh, textures.asphaltRoad, ax, 0.02, 0, { boundingY: 0, boundingScale: 1.5, castShadow: false });
  for (const sz of streetsZ) {
    pushItem(staticRenderItems, roadMesh, textures.asphaltRoad, 0, 0.025, sz, { yawRad: Math.PI * 0.5, boundingY: 0, boundingScale: 1.5, castShadow: false });
  }
  // Roads at any angle and raised roads, merged into one mesh per tile and texture (a
  // city has hundreds of stretches): ground strips with round caps at the joins, then
  // deck slabs with crash barriers, round pads over raised joins, and pillars.
  const tiles = new Map<string, { x: number; z: number; road: PlacedMesh[]; concrete: PlacedMesh[]; walk: PlacedMesh[] }>();
  const tileOf = (x: number, z: number) => {
    const tx = Math.floor(x / ROAD_TILE_M);
    const tz = Math.floor(z / ROAD_TILE_M);
    const key = `${tx},${tz}`;
    let t = tiles.get(key);
    if (!t) tiles.set(key, (t = { x: (tx + 0.5) * ROAD_TILE_M, z: (tz + 0.5) * ROAD_TILE_M, road: [], concrete: [], walk: [] }));
    return t;
  };
  const { nodes: roadNodes } = bake.roadGraph;
  const capMeshes = new Map<string, MeshData>();
  const capMesh = (r: number, h: number): MeshData => {
    const key = `${r}:${h}`;
    let m = capMeshes.get(key);
    if (!m) capMeshes.set(key, (m = createCylinderMesh(r, r, h, 20, [1, 1, 1])));
    return m;
  };
  const capped = new Set<string>();
  for (const e of bake.pathEdges) {
    const A = roadNodes[e.a];
    const B = roadNodes[e.b];
    const dx = B.x - A.x;
    const dz = B.z - A.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) continue;
    const strip = createPlaneMesh(e.halfWidth * 2, len, 1, Math.max(1, Math.round(len / 20)), [1, 1, 1]);
    tileOf((A.x + B.x) * 0.5, (A.z + B.z) * 0.5).road.push({ mesh: strip, x: (A.x + B.x) * 0.5, y: PATH_ROAD_Y, z: (A.z + B.z) * 0.5, yaw: Math.atan2(dx, dz) });
    for (const n of [A, B]) {
      const key = `${n.id}:${e.halfWidth}`;
      if (capped.has(key)) continue;
      capped.add(key);
      tileOf(n.x, n.z).road.push({ mesh: capMesh(e.halfWidth, 0.02), x: n.x, y: PATH_ROAD_Y - 0.012, z: n.z });
    }
  }
  // Sidewalks along the streets drawn as paths (one mesh per tile, like the roads).
  const kerbed = new Set<string>();
  for (const e of bake.sidewalkEdges) {
    const A = roadNodes[e.a];
    const B = roadNodes[e.b];
    const dx = B.x - A.x;
    const dz = B.z - A.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) continue;
    const w = e.halfWidth * 2;
    const strip = createPlaneMesh(w, len, Math.max(1, Math.round(w / SIDEWALK_TILE_M)), Math.max(1, Math.round(len / SIDEWALK_TILE_M)), [1, 1, 1]);
    tileOf((A.x + B.x) * 0.5, (A.z + B.z) * 0.5).walk.push({ mesh: strip, x: (A.x + B.x) * 0.5, y: SIDEWALK_Y, z: (A.z + B.z) * 0.5, yaw: Math.atan2(dx, dz) });
    for (const n of [A, B]) {
      const key = `${n.id}:${e.halfWidth}`;
      if (kerbed.has(key)) continue;
      kerbed.add(key);
      tileOf(n.x, n.z).walk.push({ mesh: capMesh(e.halfWidth, 0.01), x: n.x, y: SIDEWALK_Y - 0.002, z: n.z });
    }
  }
  const padded = new Set<number>();
  for (const e of bake.deckEdges) {
    const A = roadNodes[e.a];
    const B = roadNodes[e.b];
    const ya = A.y ?? 0;
    const yb = B.y ?? 0;
    const dx = B.x - A.x;
    const dz = B.z - A.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) continue;
    const { top, body } = createDeckMeshes(len, e.halfWidth, yb - ya, DECK_THICKNESS_M, DECK_RAIL_HEIGHT_M);
    const mx = (A.x + B.x) * 0.5;
    const my = (ya + yb) * 0.5 + 0.01;
    const mz = (A.z + B.z) * 0.5;
    const tile = tileOf(mx, mz);
    const yaw = Math.atan2(dx, dz);
    tile.road.push({ mesh: top, x: mx, y: my, z: mz, yaw });
    tile.concrete.push({ mesh: body, x: mx, y: my, z: mz, yaw });
    for (const n of [A, B]) {
      const y = n.y ?? 0;
      if (y <= 0.3 || padded.has(n.id)) continue;
      padded.add(n.id);
      tileOf(n.x, n.z).road.push({ mesh: capMesh(e.halfWidth, DECK_THICKNESS_M), x: n.x, y: y + 0.005 - DECK_THICKNESS_M * 0.5, z: n.z });
    }
  }
  // Bridges over water of any shape: a flat deck with barriers, the road's own surface on top.
  for (const b of bake.waterBridges) {
    const { top, body } = createDeckMeshes(b.lengthM, b.widthM * 0.5, 0, WATER_BRIDGE_THICKNESS_M, DECK_RAIL_HEIGHT_M);
    const tile = tileOf(b.x, b.z);
    // The deck meshes run along local +z; the bridge's yaw is a ramp collider's (facing -z), the same line.
    tile.road.push({ mesh: top, x: b.x, y: WATER_BRIDGE_Y, z: b.z, yaw: b.yawRad });
    tile.concrete.push({ mesh: body, x: b.x, y: WATER_BRIDGE_Y, z: b.z, yaw: b.yawRad });
  }
  for (const p of bake.deckPillars) {
    const pillar = createBoxMesh(PILLAR_HALF_M * 2, p.top, PILLAR_HALF_M * 2, [1, 1, 1], Math.max(1, Math.round(p.top / 4)));
    tileOf(p.x, p.z).concrete.push({ mesh: pillar, x: p.x, y: p.top * 0.5, z: p.z });
  }
  // The roads out of town run on past the map edge into the fog.
  for (const x of bake.edgeExits) {
    const len = Math.hypot(x.edgeX - x.x, x.edgeZ - x.z) + OUTSKIRTS_M;
    const steps = Math.ceil(len / ROAD_TILE_M);
    // One strip per road tile, so each stays in the tile that draws it.
    for (let i = 0; i < steps; i++) {
      const s0 = (i * len) / steps;
      const s1 = ((i + 1) * len) / steps;
      const mx = x.x + x.dirX * (s0 + s1) * 0.5;
      const mz = x.z + x.dirZ * (s0 + s1) * 0.5;
      const strip = createPlaneMesh(x.halfWidth * 2, s1 - s0, 1, Math.max(1, Math.round((s1 - s0) / 20)), [1, 1, 1]);
      tileOf(mx, mz).road.push({ mesh: strip, x: mx, y: PATH_ROAD_Y, z: mz, yaw: Math.atan2(x.dirX, x.dirZ) });
    }
  }
  for (const t of tiles.values()) {
    for (const [parts, texture] of [[t.walk, textures.sidewalkTile], [t.road, textures.asphaltRoad], [t.concrete, textures.concreteWall]] as const) {
      if (parts.length === 0) continue;
      // Sidewalks lie flat; road tiles hold raised decks, which do cast.
      pushItem(staticRenderItems, renderer.uploadMesh(mergePlacedMeshes(parts, t.x, t.z)), texture, t.x, 0, t.z, {
        boundingY: 4,
        boundingScale: 1.05,
        castShadow: parts !== t.walk,
      });
    }
  }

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
    const gaps = bake.edgeExits
      .filter((x) => x.side === side)
      .map((x) => {
        // The road crosses the wall at a slant: the gap is wider by 1 / cos of the angle.
        const across = Math.max(Math.abs(alongX ? x.dirZ : x.dirX), 0.35);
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
    for (const [a, b] of mergeRuns(gaps)) {
      const len = Math.min(b, halfExtent + wallT) - Math.max(a, -halfExtent - wallT);
      if (len < 0.5) continue;
      const mesh = renderer.uploadMesh(
        alongX
          ? createBoxMesh(len, EXIT_BARRIER_HEIGHT_M, 0.6, [1, 1, 1], Math.max(1, len / 2.5))
          : createBoxMesh(0.6, EXIT_BARRIER_HEIGHT_M, len, [1, 1, 1], Math.max(1, len / 2.5)),
      );
      const mid = (Math.max(a, -halfExtent - wallT) + Math.min(b, halfExtent + wallT)) * 0.5;
      const line = side === 'north' || side === 'west' ? -halfExtent - 0.3 : halfExtent + 0.3;
      pushItem(staticRenderItems, mesh, textures.rampHazard, alongX ? mid : line, EXIT_BARRIER_HEIGHT_M * 0.5, alongX ? line : mid, { boundingScale: 1.3 });
    }
  }
  // Open ground to the horizon, under the roads out of town.
  pushItem(staticRenderItems, renderer.uploadMesh(createPlaneMesh(mapSize + OUTSKIRTS_M * 2, mapSize + OUTSKIRTS_M * 2, 24, 24, [0.86, 0.9, 0.8])), textures.grassPark, 0, -0.06, 0, {
    boundingY: 0,
    boundingScale: 2.0,
    castShadow: false,
  });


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

  // 5. Buildings, landmarks, ramps and circuit barriers.
  for (const piece of bake.pieces) {
    addPiece(renderer, textures, piece, piece.circuitOnly ? circuitRenderItems : staticRenderItems);
  }

  // 6. Fixed bridge decks.
  for (const b of bake.bridges) {
    const mesh = renderer.uploadMesh(createBoxMesh(b.lengthM, 0.6, b.widthM, [1, 1, 1], 4));
    pushItem(staticRenderItems, mesh, textures.bridgeDeck, b.x, 0.3, b.z);
  }

  // 7. Drawbridge leaves (posed every frame in updateDynamicWorld).
  const leaves: { west: RenderItem; east: RenderItem } | null = bake.drawbridge
    ? (() => {
        const { x, z, halfSpan, width } = bake.drawbridge;
        const leafMesh = renderer.uploadMesh(createBoxMesh(halfSpan, 0.65, width, [1, 1, 1], 3));
        const opts = { boundingY: 2, boundingScale: 1.4 };
        return {
          west: pushItem(staticRenderItems, leafMesh, textures.bridgeDeck, x - halfSpan * 0.5, 0.35, z, opts),
          east: pushItem(staticRenderItems, leafMesh, textures.bridgeDeck, x + halfSpan * 0.5, 0.35, z, opts),
        };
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

  // 9. Instanced breakable props.
  const crateMesh = renderer.uploadMesh(createBoxMesh(1.3, 1.3, 1.3, [1, 1, 1], 1));
  const barrelMesh = renderer.uploadMesh(createCylinderMesh(0.52, 0.52, 1.35, 10, [1, 1, 1]));
  const poleMesh = renderer.uploadMesh(createCylinderMesh(0.14, 0.22, 4.4, 8, [0.95, 0.78, 0.16]));
  const hydrantMesh = renderer.uploadMesh(createCylinderMesh(0.28, 0.34, 1.05, 8, [1, 1, 1]));

  const seeds = bake.props;
  const { props } = sim;

  const countOf = (kind: (typeof seeds)[number]['kind']) => Math.max(1, seeds.filter((p) => p.kind === kind).length);
  const crateBatch = renderer.createInstancedBatch(crateMesh, textures.crateWood, countOf('crate'));
  const barrelBatch = renderer.createInstancedBatch(barrelMesh, textures.barrelStripe, countOf('barrel'));
  const poleBatch = renderer.createInstancedBatch(poleMesh, textures.white, countOf('pole'));
  const hydrantBatch = renderer.createInstancedBatch(hydrantMesh, textures.hydrantRed, countOf('hydrant'));

  const tmpPos = vec3.create();
  const tmpRot = quat.identity();
  const tmpScale = vec3.create(1, 1, 1);
  const tmpMat = mat4.create();

  const updatePropInstances = (alpha: number): void => {
    let ci = 0;
    let bi = 0;
    let pi = 0;
    let hi = 0;
    for (let i = 0; i < props.length; i++) {
      const p = props[i];
      vec3.lerp(tmpPos, p.prevPosition, p.position, alpha);
      quat.slerp(tmpRot, p.prevRotation, p.rotation, alpha);
      mat4.fromPositionQuatScale(tmpMat, tmpPos, tmpRot, tmpScale);
      if (p.kind === 'crate') renderer.setInstanceTransform(crateBatch, ci++, tmpMat, p.tint);
      else if (p.kind === 'barrel') renderer.setInstanceTransform(barrelBatch, bi++, tmpMat, p.tint);
      else if (p.kind === 'pole') renderer.setInstanceTransform(poleBatch, pi++, tmpMat, p.tint);
      else renderer.setInstanceTransform(hydrantBatch, hi++, tmpMat, p.tint);
    }
    renderer.uploadInstancedBatch(crateBatch, ci);
    renderer.uploadInstancedBatch(barrelBatch, bi);
    renderer.uploadInstancedBatch(poleBatch, pi);
    renderer.uploadInstancedBatch(hydrantBatch, hi);
  };
  updatePropInstances(1);

  // 10. Traffic signals: post, housing and one lit lamp per head. The lamp
  // sits in the red, amber or green slot, so the state reads without colour.
  const { signalHeads } = bake;
  const signalBatch = renderer.createInstancedBatch(
    renderer.uploadMesh(createBoxMesh(1, 1, 1, [1, 1, 1])),
    textures.white,
    Math.max(1, signalHeads.length * 3),
  );
  const signalShown: Array<SignalLight | null> = signalHeads.map(() => null);
  const signalRot = quat.identity();
  const signalPos = vec3.create();
  const signalScale = vec3.create();
  const placeSignalPart = (index: number, x: number, y: number, z: number, w: number, h: number, tint: RGBA) => {
    vec3.set(signalPos, x, y, z);
    vec3.set(signalScale, w, h, w);
    mat4.fromPositionQuatScale(tmpMat, signalPos, signalRot, signalScale);
    renderer.setInstanceTransform(signalBatch, index, tmpMat, tint);
  };
  const updateSignals = (elapsedTime: number): void => {
    let changed = false;
    for (let i = 0; i < signalHeads.length; i++) {
      const light = signalLight(signalHeads[i].node, signalHeads[i].axis, elapsedTime);
      if (light !== signalShown[i]) {
        signalShown[i] = light;
        changed = true;
      }
    }
    if (!changed) return;
    let k = 0;
    for (let i = 0; i < signalHeads.length; i++) {
      const { x, z } = signalHeads[i];
      const light = signalShown[i] ?? 'red';
      placeSignalPart(k++, x, 2.6, z, 0.22, 5.2, SIGNAL_POST_TINT);
      placeSignalPart(k++, x, 5.9, z, 0.7, 1.8, SIGNAL_HOUSING_TINT);
      placeSignalPart(k++, x, SIGNAL_LAMP_Y[light], z, 0.78, 0.5, SIGNAL_LAMP_TINT[light]);
    }
    renderer.uploadInstancedBatch(signalBatch, k);
  };
  updateSignals(0);

  // 11. Zebra crosswalks over every paved road leg of every signalised junction.
  // Stripes are laid along the crossing (its yaw turns a stripe's narrow side that way).
  const stripeCenters: Array<{ x: number; z: number; yaw: number }> = [];
  for (const { span } of bake.roadGraph.crosswalks ?? []) {
    const len = Math.hypot(span.b.x - span.a.x, span.b.z - span.a.z) || 1;
    const ux = (span.b.x - span.a.x) / len;
    const uz = (span.b.z - span.a.z) / len;
    const yaw = Math.atan2(-uz, ux);
    const cx = (span.a.x + span.b.x) * 0.5;
    const cz = (span.a.z + span.b.z) * 0.5;
    for (let k = -ZEBRA_STRIPES_HALF; k <= ZEBRA_STRIPES_HALF; k++) {
      const off = k * ZEBRA_STRIPE_PITCH_M;
      stripeCenters.push({ x: cx + ux * off, z: cz + uz * off, yaw });
    }
  }
  const stripeRot = quat.identity();
  const crosswalkBatch = renderer.createInstancedBatch(
    renderer.uploadMesh(createBoxMesh(1, 1, 1, [1, 1, 1])),
    textures.white,
    Math.max(1, stripeCenters.length),
  );
  crosswalkBatch.castShadow = false;
  stripeCenters.forEach((st, i) => {
    vec3.set(signalPos, st.x, 0.046, st.z);
    vec3.set(signalScale, ZEBRA_STRIPE_WIDTH_M, 0.01, CROSSWALK_WIDTH_M);
    quat.fromEulerYXZ(stripeRot, st.yaw, 0, 0);
    mat4.fromPositionQuatScale(tmpMat, signalPos, stripeRot, signalScale);
    renderer.setInstanceTransform(crosswalkBatch, i, tmpMat, ZEBRA_TINT);
  });
  renderer.uploadInstancedBatch(crosswalkBatch, stripeCenters.length);

  // Street lamps (roadmap 4.2): a post with an arm, and a head that glows after dark.
  const streetLamps = placeStreetLamps(bake, sim);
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
    renderer.uploadInstancedBatch(lampPostBatch, streetLamps.length);
    renderer.uploadInstancedBatch(lampHeadBatch, streetLamps.length);
  }

  const carQ = quat.identity();
  const carPos = vec3.create();

  const updateVisuals = (elapsedTime: number): void => {
    updateSignals(elapsedTime);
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
      mat4.fromPositionQuatScale(leaves.west.worldMatrix, leafPos, leafQ, LEAF_SCALE);
      vec3.set(leaves.west.boundingCenter, wCx, cy, z);

      const eCx = x + leafLength - halfLeaf * cosA;
      quat.fromAxisAngle(leafQ, LEAF_AXIS, -angle);
      vec3.set(leafPos, eCx, cy, z);
      mat4.fromPositionQuatScale(leaves.east.worldMatrix, leafPos, leafQ, LEAF_SCALE);
      vec3.set(leaves.east.boundingCenter, eCx, cy, z);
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
    circuitRenderItems,
    crateBatch,
    barrelBatch,
    poleBatch,
    hydrantBatch,
    signalBatch,
    crosswalkBatch,
    streetLamps,
    lampPostBatch,
    lampHeadBatch,
    batches: [crateBatch, barrelBatch, poleBatch, hydrantBatch, signalBatch, crosswalkBatch, lampPostBatch, lampHeadBatch],
    mapLayout: mapColors
      ? {
          ...bake.mapLayout,
          blocks: bake.mapLayout.blocks.map((b) => ({ ...b, color: (b.material && mapColors[b.material]) || b.color })),
          areas: bake.mapLayout.areas.map((a) => ({ ...a, color: mapColors[a.material] || a.color })),
        }
      : bake.mapLayout,
    updateVisuals,
    updatePropInstances,
  };
  // The same object as the sim, so systems holding either see one city.
  const cityWorld: CityWorld = Object.assign(sim, visuals);
  updateVisuals(0);
  return cityWorld;
}

function addPiece(renderer: WebGL2Renderer, textures: ProceduralTextureSet, piece: StaticPiece, list: RenderItem[]): void {
  const [w, h, d] = piece.size;
  const texture = materialTexture(textures, piece.material);
  let mesh: GPUMesh;
  let y = piece.y;
  switch (piece.builder) {
    case 'ramp':
      mesh = renderer.uploadMesh(createRampMesh(w, h, d, [1, 1, 1]));
      break;
    case 'fountain':
      mesh = renderer.uploadMesh(createCylinderMesh(w * 0.5 - 0.3, w * 0.5 + 0.7, h, 14, [0.85, 0.87, 0.9]));
      y += h * 0.5;
      break;
    default: {
      const uvScale = FACADE_MATERIALS.has(piece.material) ? Math.max(2, Math.round(Math.max(w, h) / 10)) : 4;
      mesh = renderer.uploadMesh(createBoxMesh(w, h, d, [1, 1, 1], uvScale));
      y += h * 0.5;
    }
  }
  list.push({
    mesh,
    texture,
    worldMatrix: makeTransform(piece.x, y, piece.z, piece.yawRad),
    tint: piece.tint,
    boundingCenter: { x: piece.x, y: piece.y + h * 0.5, z: piece.z },
    boundingScale: 1.2,
    litWindows: FACADE_MATERIALS.has(piece.material),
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
