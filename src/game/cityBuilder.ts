import { mat4, Mat4, quat, vec3, Vec3 } from '../engine/math';
import {
  createBoxMesh,
  createCylinderMesh,
  createElevatedTrainCarMesh,
  createPlaneMesh,
  createRampMesh,
} from '../engine/mesh';
import {
  createRampCollider,
  DynamicPropBody,
  SpatialHashGrid,
  StaticBoxCollider,
  StaticCollider,
  StaticRampCollider,
  SurfaceType,
} from '../engine/physics';
import { PropGrid } from '../engine/propGrid';
import { GPUMesh, InstancedMeshBatch, RenderItem, WebGL2Renderer } from '../engine/renderer';
import { ProceduralTextureSet } from '../engine/textures';
import { cityCrosswalks, Crosswalk, CROSSWALK_WIDTH_M } from './crosswalks';
import {
  createDrawbridgeWalls,
  DrawbridgeColliders,
  drawbridgeAngleRad,
  drawbridgeOpenRatio,
  isDrawbridgeBlocking,
  poseDrawbridgeColliders,
} from './drawbridge';
import { quayWalls, RiverLayout } from './river';
import { closeBlockedRoadNodes } from './roadRoute';
import { isSignalized, SignalAxis, SignalLight, signalLight } from './trafficRules';

export interface CityBlockRect {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  kind: 'building' | 'park' | 'water' | 'bridge' | 'deck' | 'plaza';
  color: string;
}

export interface CityRoadNode {
  id: number;
  x: number;
  z: number;
  neighbors: number[];
}

export interface CityRoadGraph {
  nodes: CityRoadNode[];
  /** Painted crosswalks; tests that build a bare graph may leave this out. */
  crosswalks?: Crosswalk[];
  loopWaypoints: Array<{ x: number; z: number }>;
}

export interface CityMapLayout {
  halfExtent: number;
  avenuesX: number[];
  streetsZ: number[];
  blocks: CityBlockRect[];
  elLoopRect: { minX: number; maxX: number; minZ: number; maxZ: number };
}

export interface CityWorld {
  halfExtent: number;
  spatialGrid: SpatialHashGrid;
  staticColliders: StaticCollider[];
  staticRenderItems: RenderItem[];
  circuitRenderItems: RenderItem[];
  circuitActive: boolean;
  props: DynamicPropBody[];
  /** Spatial index over `props`, rebuilt every fixed step after they move. */
  propGrid: PropGrid;
  crateBatch: InstancedMeshBatch;
  barrelBatch: InstancedMeshBatch;
  poleBatch: InstancedMeshBatch;
  hydrantBatch: InstancedMeshBatch;
  /** Traffic signal posts and lamps at every junction (lamps change with the cycle). */
  signalBatch: InstancedMeshBatch;
  /** Zebra stripes of every crosswalk (static). */
  crosswalkBatch: InstancedMeshBatch;
  mapLayout: CityMapLayout;
  roadGraph: CityRoadGraph;
  drawbridgeAngleRad: number;
  /** Where the drawbridge is: its leaves are hinged at x ± halfSpan on the street at z. */
  drawbridge: { x: number; z: number; halfSpan: number; width: number };
  /** The harbour river: walled banks and where to put back a car that ends up in it. */
  river: RiverLayout;
  drawbridgeOpenRatio: number;
  trainPose: { x: number; z: number; yawRad: number };
  getSurfaceAt: (x: number, z: number) => SurfaceType;
  setCircuitMode: (active: boolean) => void;
  updateDynamicWorld: (elapsedTime: number) => void;
  updatePropInstances: (alpha: number) => void;
  resetProps: () => void;
}

interface PropSeed {
  x: number;
  y: number;
  z: number;
  kind: 'crate' | 'barrel' | 'pole' | 'hydrant';
}

function makeTransform(x: number, y: number, z: number, yawRad = 0): Mat4 {
  const m = mat4.create();
  const q = quat.identity();
  if (yawRad !== 0) quat.fromEulerYXZ(q, yawRad, 0, 0);
  mat4.fromPositionQuatScale(m, { x, y, z }, q, { x: 1, y: 1, z: 1 });
  return m;
}

/** Signal posts stand this far from a junction's centre on each axis (on the corner sidewalk). */
const SIGNAL_CORNER_OFFSET = 11.5;
const LEAF_AXIS: Readonly<Vec3> = { x: 0, y: 0, z: 1 };
const LEAF_SCALE: Readonly<Vec3> = { x: 1, y: 1, z: 1 };
/** Zebra stripes: 9 painted bars, 1 m wide every 2 m, across the 20 m road. */
const ZEBRA_STRIPES_HALF = 4;
const ZEBRA_STRIPE_PITCH_M = 2;
const ZEBRA_STRIPE_WIDTH_M = 1;
const ZEBRA_TINT: [number, number, number, number] = [0.9, 0.9, 0.86, 1];
const SIGNAL_POST_TINT: [number, number, number, number] = [0.22, 0.23, 0.25, 1];
const SIGNAL_HOUSING_TINT: [number, number, number, number] = [0.1, 0.1, 0.11, 1];
/** Tints above 1 keep the lit lamp bright under dim lighting. */
const SIGNAL_LAMP_TINT: Record<SignalLight, [number, number, number, number]> = {
  red: [3.2, 0.35, 0.3, 1],
  amber: [3.0, 1.9, 0.25, 1],
  green: [0.35, 2.8, 0.9, 1],
};
const SIGNAL_LAMP_Y: Record<SignalLight, number> = { red: 6.45, amber: 5.9, green: 5.35 };

/** Central Park fountain: in the park's south-east quarter, clear of the two drives through the park. */
export const PARK_FOUNTAIN = { x: 98, z: 99, halfSize: 6.8 } as const;

/** North-south avenues and east-west streets of Midtown (world x / z of each road's centre line). */
export const MIDTOWN_AVENUES_X: readonly number[] = [-210, -120, -30, 60, 148, 260];
export const MIDTOWN_STREETS_Z: readonly number[] = [-210, -120, -30, 60, 150, 240];

/**
 * One road node per intersection, linked to its grid neighbours. The river runs
 * between the last two avenues: only the bridge streets (rows 1 and 3) cross it.
 */
export function buildRoadNodes(avenuesX: readonly number[], streetsZ: readonly number[]): CityRoadNode[] {
  const roadNodes: CityRoadNode[] = [];
  const cols = avenuesX.length;
  const rows = streetsZ.length;
  const isBridgeRow = (r: number) => r === 1 || r === 3;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const id = r * cols + c;
      const neighbors: number[] = [];
      if (c > 0 && (c !== 5 || isBridgeRow(r))) neighbors.push(id - 1);
      if (c < cols - 1 && (c !== 4 || isBridgeRow(r))) neighbors.push(id + 1);
      if (r > 0) neighbors.push(id - cols);
      if (r < rows - 1) neighbors.push(id + cols);
      roadNodes.push({ id, x: avenuesX[c], z: streetsZ[r], neighbors });
    }
  }
  return roadNodes;
}

/** Half the width of every avenue and street (roads are 20 m wide). */
export const ROAD_HALF_WIDTH_M = 10;

export interface GroundRect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

/**
 * Splits a ground rectangle (a park, a plaza) into the pieces left between the
 * avenues and streets that cross it, so those roads stay visible and drivable.
 */
export function splitAroundRoads(
  rect: GroundRect,
  avenuesX: readonly number[],
  streetsZ: readonly number[],
  roadHalfWidth: number,
): GroundRect[] {
  const cuts = (lo: number, hi: number, roads: readonly number[]): Array<[number, number]> => {
    const spans: Array<[number, number]> = [];
    let start = lo;
    for (const r of [...roads].sort((a, b) => a - b)) {
      if (r + roadHalfWidth <= lo || r - roadHalfWidth >= hi) continue;
      if (r - roadHalfWidth > start) spans.push([start, r - roadHalfWidth]);
      start = Math.max(start, r + roadHalfWidth);
    }
    if (hi > start) spans.push([start, hi]);
    return spans;
  };
  const out: GroundRect[] = [];
  for (const [x0, x1] of cuts(rect.x0, rect.x1, avenuesX)) {
    for (const [z0, z1] of cuts(rect.z0, rect.z1, streetsZ)) out.push({ x0, x1, z0, z1 });
  }
  return out;
}

export function createMidtownCity(
  renderer: WebGL2Renderer,
  textures: ProceduralTextureSet,
): CityWorld {
  const halfExtent = 320;
  const baseStaticColliders: StaticCollider[] = [];
  const circuitColliders: StaticBoxCollider[] = [];
  const staticRenderItems: RenderItem[] = [];
  const circuitRenderItems: RenderItem[] = [];
  const mapBlocks: CityBlockRect[] = [];

  // 1. Base Asphalt Ground Plane (640m x 640m)
  const floorMesh = renderer.uploadMesh(createPlaneMesh(640, 640, 64, 64, [0.92, 0.94, 0.96]));
  staticRenderItems.push({
    mesh: floorMesh,
    texture: textures.asphaltGrid,
    worldMatrix: makeTransform(0, 0, 0),
    tint: [1, 1, 1, 1],
    boundingCenter: { x: 0, y: 0, z: 0 },
    boundingScale: 2.0,
  });

  // 2. Major City Avenues & Cross Streets
  const avenuesX = [...MIDTOWN_AVENUES_X];
  const streetsZ = [...MIDTOWN_STREETS_Z];

  const nsRoadMesh = renderer.uploadMesh(createPlaneMesh(20, 620, 1, 32, [1, 1, 1]));
  for (const ax of avenuesX) {
    staticRenderItems.push({
      mesh: nsRoadMesh,
      texture: textures.asphaltRoad,
      worldMatrix: makeTransform(ax, 0.02, 0, 0),
      tint: [1, 1, 1, 1],
      boundingCenter: { x: ax, y: 0, z: 0 },
      boundingScale: 1.5,
    });
  }

  const ewRoadMesh = renderer.uploadMesh(createPlaneMesh(20, 620, 1, 32, [1, 1, 1]));
  for (const sz of streetsZ) {
    staticRenderItems.push({
      mesh: ewRoadMesh,
      texture: textures.asphaltRoad,
      worldMatrix: makeTransform(0, 0.025, sz, Math.PI * 0.5),
      tint: [1, 1, 1, 1],
      boundingCenter: { x: 0, y: 0, z: sz },
      boundingScale: 1.5,
    });
  }

  // 3. Harbor River (North-South channel x = 166..218)
  const riverX = 192;
  const riverW = 52;
  const riverMesh = renderer.uploadMesh(createPlaneMesh(riverW, 640, 4, 48, [1, 1, 1]));
  staticRenderItems.push({
    mesh: riverMesh,
    texture: textures.waterRiver,
    worldMatrix: makeTransform(riverX, 0.04, 0),
    tint: [1, 1, 1, 1],
    boundingCenter: { x: riverX, y: 0, z: 0 },
    boundingScale: 1.6,
  });
  mapBlocks.push({
    x: riverX,
    z: 0,
    w: riverW,
    d: 640,
    h: 0,
    kind: 'water',
    color: '#1d4ed8',
  });

  // 4. Perimeter Harbor & Highway Retaining Walls
  const wallH = 6.5;
  const wallT = 4;
  const wallNS = renderer.uploadMesh(createBoxMesh(644, wallH, wallT, [0.9, 0.92, 0.95], 36));
  const wallEW = renderer.uploadMesh(createBoxMesh(wallT, wallH, 644, [0.9, 0.92, 0.95], 36));
  const addBoundary = (mesh: GPUMesh, x: number, z: number): void => {
    staticRenderItems.push({
      mesh,
      texture: textures.concreteWall,
      worldMatrix: makeTransform(x, wallH * 0.5, z),
      tint: [1, 1, 1, 1],
      boundingCenter: { x, y: wallH * 0.5, z },
      boundingScale: 1.5,
    });
  };
  addBoundary(wallNS, 0, -halfExtent - wallT * 0.5);
  addBoundary(wallNS, 0, halfExtent + wallT * 0.5);
  addBoundary(wallEW, -halfExtent - wallT * 0.5, 0);
  addBoundary(wallEW, halfExtent + wallT * 0.5, 0);

  const sidewalkRects: Array<{ x0: number; x1: number; z0: number; z1: number }> = [];

  const addSidewalk = (cx: number, cz: number, w: number, d: number): void => {
    const mesh = renderer.uploadMesh(createPlaneMesh(w, d, Math.round(w / 6), Math.round(d / 6), [1, 1, 1]));
    staticRenderItems.push({
      mesh,
      texture: textures.sidewalkTile,
      worldMatrix: makeTransform(cx, 0.035, cz),
      tint: [1, 1, 1, 1],
      boundingCenter: { x: cx, y: 0, z: cz },
      boundingScale: 1.2,
    });
    sidewalkRects.push({
      x0: cx - w * 0.5,
      x1: cx + w * 0.5,
      z0: cz - d * 0.5,
      z1: cz + d * 0.5,
    });
  };

  const addBuilding = (
    cx: number,
    cz: number,
    w: number,
    h: number,
    d: number,
    style: 'glass' | 'brick' | 'limestone',
    tint: [number, number, number, number] = [1, 1, 1, 1],
  ): void => {
    const tex =
      style === 'glass'
        ? textures.buildingGlass
        : style === 'brick'
          ? textures.buildingBrick
          : textures.buildingLimestone;
    const uvScale = Math.max(2, Math.round(Math.max(w, h) / 10));
    const mesh = renderer.uploadMesh(createBoxMesh(w, h, d, [1, 1, 1], uvScale));
    staticRenderItems.push({
      mesh,
      texture: tex,
      worldMatrix: makeTransform(cx, h * 0.5, cz),
      tint,
      boundingCenter: { x: cx, y: h * 0.5, z: cz },
      boundingScale: 1.15,
    });
    baseStaticColliders.push({
      kind: 'box',
      min: { x: cx - w * 0.5, y: 0, z: cz - d * 0.5 },
      max: { x: cx + w * 0.5, y: h, z: cz + d * 0.5 },
    });
    mapBlocks.push({
      x: cx,
      z: cz,
      w,
      d,
      h,
      kind: 'building',
      color: style === 'glass' ? '#475569' : style === 'brick' ? '#7c3f2f' : '#8b8378',
    });
  };

  const addRamp = (
    cx: number,
    baseY: number,
    cz: number,
    w: number,
    h: number,
    l: number,
    yawRad = 0,
    tex: WebGLTexture = textures.rampHazard,
  ): StaticRampCollider => {
    const mesh = renderer.uploadMesh(createRampMesh(w, h, l, [1, 1, 1]));
    staticRenderItems.push({
      mesh,
      texture: tex,
      worldMatrix: makeTransform(cx, baseY, cz, yawRad),
      tint: [1, 1, 1, 1],
      boundingCenter: { x: cx, y: baseY + h * 0.5, z: cz },
      boundingScale: 1.15,
    });
    const col = createRampCollider(cx, baseY, cz, w, h, l, yawRad);
    baseStaticColliders.push(col);
    return col;
  };

  // 5. Downtown Skyscraper Blocks with drive-through alleys
  const downtownBlocks: Array<[number, number]> = [
    [-165, -165],
    [-75, -165],
    [-165, -75],
    [-75, -75],
    [15, -165],
    [105, -165],
    [15, -75],
    [105, -75],
    [-260, -165],
    [-260, -75],
    [-260, 15],
    [-165, 15],
    [-75, 15],
  ];

  downtownBlocks.forEach(([bx, bz], idx) => {
    addSidewalk(bx, bz, 64, 64);
    const h1 = 22 + ((idx * 13) % 34);
    const h2 = 16 + ((idx * 19) % 28);
    const styles: Array<'glass' | 'brick' | 'limestone'> = ['glass', 'limestone', 'brick'];
    const s1 = styles[idx % 3];
    const s2 = styles[(idx + 1) % 3];
    if (idx % 2 === 0) {
      addBuilding(bx - 16, bz - 10, 24, h1, 36, s1);
      addBuilding(bx + 16, bz + 10, 24, h2, 36, s2);
    } else {
      addBuilding(bx - 10, bz - 16, 36, h1, 24, s1);
      addBuilding(bx + 10, bz + 16, 36, h2, 24, s2);
    }
  });

  // 6. Central City Park (x = -10..126, z = -8..128)
  const parkCx = 58;
  const parkCz = 60;
  const parkW = 136;
  const parkD = 136;
  // The avenue and street through the park stay asphalt: grass goes on the lawns between them.
  const parkLawns = splitAroundRoads(
    { x0: parkCx - parkW * 0.5, x1: parkCx + parkW * 0.5, z0: parkCz - parkD * 0.5, z1: parkCz + parkD * 0.5 },
    avenuesX,
    streetsZ,
    ROAD_HALF_WIDTH_M,
  );
  for (const lawn of parkLawns) {
    const w = lawn.x1 - lawn.x0;
    const d = lawn.z1 - lawn.z0;
    const cx = (lawn.x0 + lawn.x1) * 0.5;
    const cz = (lawn.z0 + lawn.z1) * 0.5;
    staticRenderItems.push({
      mesh: renderer.uploadMesh(createPlaneMesh(w, d, (w / parkW) * 14, (d / parkD) * 14, [1, 1, 1])),
      texture: textures.grassPark,
      worldMatrix: makeTransform(cx, 0.03, cz),
      tint: [1, 1, 1, 1],
      boundingCenter: { x: cx, y: 0, z: cz },
      boundingScale: 1.4,
    });
  }
  mapBlocks.push({
    x: parkCx,
    z: parkCz,
    w: parkW,
    d: parkD,
    h: 0,
    kind: 'park',
    color: '#2e7d32',
  });

  const fountainMesh = renderer.uploadMesh(createCylinderMesh(6.5, 7.5, 1.4, 14, [0.85, 0.87, 0.9]));
  staticRenderItems.push({
    mesh: fountainMesh,
    texture: textures.sidewalkTile,
    worldMatrix: makeTransform(PARK_FOUNTAIN.x, 0.7, PARK_FOUNTAIN.z),
    tint: [1, 1, 1, 1],
    boundingCenter: { x: PARK_FOUNTAIN.x, y: 0.7, z: PARK_FOUNTAIN.z },
    boundingScale: 1.2,
  });
  baseStaticColliders.push({
    kind: 'box',
    min: { x: PARK_FOUNTAIN.x - PARK_FOUNTAIN.halfSize, y: 0, z: PARK_FOUNTAIN.z - PARK_FOUNTAIN.halfSize },
    max: { x: PARK_FOUNTAIN.x + PARK_FOUNTAIN.halfSize, y: 1.4, z: PARK_FOUNTAIN.z + PARK_FOUNTAIN.halfSize },
  });
  addRamp(parkCx - 24, 0, parkCz + 22, 11, 2.8, 13, 0);
  addRamp(parkCx + 24, 0, parkCz - 22, 11, 2.8, 13, Math.PI);

  // 7. Civic Stadium / Stunt Plaza
  addSidewalk(-120, 150, 130, 110);
  mapBlocks.push({
    x: -120,
    z: 150,
    w: 130,
    d: 110,
    h: 0,
    kind: 'plaza',
    color: '#64748b',
  });
  addBuilding(-165, 195, 36, 18, 28, 'limestone');
  addBuilding(-75, 195, 36, 18, 28, 'limestone');
  const deckMesh = renderer.uploadMesh(createBoxMesh(28, 3.0, 28, [1, 1, 1], 4));
  staticRenderItems.push({
    mesh: deckMesh,
    texture: textures.concreteWall,
    worldMatrix: makeTransform(-120, 1.5, 150),
    tint: [0.9, 0.92, 0.96, 1],
    boundingCenter: { x: -120, y: 1.5, z: 150 },
    boundingScale: 1.2,
  });
  baseStaticColliders.push({
    kind: 'box',
    min: { x: -134, y: 0, z: 136 },
    max: { x: -106, y: 3.0, z: 164 },
  });
  addRamp(-120, 0, 172, 12, 3.0, 16, 0);
  addRamp(-120, 0, 128, 12, 3.0, 16, Math.PI);

  // South-Central Mid-Rise Blocks
  addSidewalk(15, 195, 64, 58);
  addBuilding(15, 195, 44, 19, 38, 'brick');
  addSidewalk(105, 195, 64, 58);
  addBuilding(105, 195, 44, 24, 38, 'glass');

  // 8. Harbor Pier District
  const harborBlocks: Array<[number, number, number, 'brick' | 'limestone' | 'glass']> = [
    [265, -185, 14, 'brick'],
    [265, -65, 12, 'limestone'],
    [265, 135, 16, 'brick'],
    [265, 220, 22, 'glass'],
  ];
  for (const [hx, hz, hh, style] of harborBlocks) {
    addSidewalk(hx + 18, hz, 48, 52);
    addBuilding(hx + 22, hz, 34, hh, 38, style);
  }

  // 9. Twin River Crossings (Fixed Bridge + Animated Drawbridge)
  const fixedBridgeMesh = renderer.uploadMesh(createBoxMesh(58, 0.6, 20, [1, 1, 1], 4));
  staticRenderItems.push({
    mesh: fixedBridgeMesh,
    texture: textures.bridgeDeck,
    worldMatrix: makeTransform(riverX, 0.3, -120),
    tint: [1, 1, 1, 1],
    boundingCenter: { x: riverX, y: 0.3, z: -120 },
    boundingScale: 1.2,
  });
  baseStaticColliders.push({
    kind: 'box',
    min: { x: riverX - 29, y: -0.2, z: -130 },
    max: { x: riverX + 29, y: 0.6, z: -110 },
  });
  mapBlocks.push({
    x: riverX,
    z: -120,
    w: 58,
    d: 20,
    h: 0,
    kind: 'bridge',
    color: '#cbd5e1',
  });

  const leafLength = 26;
  const leafWidth = 20;
  const leafMesh = renderer.uploadMesh(createBoxMesh(leafLength, 0.65, leafWidth, [1, 1, 1], 3));

  const westLeafItem: RenderItem = {
    mesh: leafMesh,
    texture: textures.bridgeDeck,
    worldMatrix: makeTransform(riverX - 13, 0.35, 60),
    tint: [1, 1, 1, 1],
    boundingCenter: { x: riverX - 13, y: 2, z: 60 },
    boundingScale: 1.4,
  };
  const eastLeafItem: RenderItem = {
    mesh: leafMesh,
    texture: textures.bridgeDeck,
    worldMatrix: makeTransform(riverX + 13, 0.35, 60),
    tint: [1, 1, 1, 1],
    boundingCenter: { x: riverX + 13, y: 2, z: 60 },
    boundingScale: 1.4,
  };
  staticRenderItems.push(westLeafItem, eastLeafItem);
  const leafQ = quat.identity();
  const leafPos = vec3.create();

  const drawbridgeCols: DrawbridgeColliders = {
    westRamp: createRampCollider(riverX - 13, 0.25, 60, leafWidth, 0.25, leafLength, -Math.PI * 0.5),
    eastRamp: createRampCollider(riverX + 13, 0.25, 60, leafWidth, 0.25, leafLength, Math.PI * 0.5),
    ...createDrawbridgeWalls(riverX, leafLength, 60, leafWidth),
  };
  baseStaticColliders.push(
    drawbridgeCols.westRamp,
    drawbridgeCols.eastRamp,
    drawbridgeCols.westWall,
    drawbridgeCols.eastWall,
  );

  mapBlocks.push({
    x: riverX,
    z: 60,
    w: 58,
    d: 20,
    h: 0,
    kind: 'bridge',
    color: '#f59e0b',
  });

  // Quay walls along both banks, open only at the two bridges (river.ts).
  const river: RiverLayout = {
    x: riverX,
    width: riverW,
    crossings: [
      { z0: -130, z1: -110 },
      { z0: 60 - leafWidth * 0.5, z1: 60 + leafWidth * 0.5 },
    ],
    halfLength: halfExtent,
    westRoadX: Math.max(...avenuesX.filter((ax) => ax < riverX)),
    eastRoadX: Math.min(...avenuesX.filter((ax) => ax > riverX)),
  };
  for (const wall of quayWalls(river)) {
    const w = wall.max.x - wall.min.x;
    const h = wall.max.y - wall.min.y;
    const d = wall.max.z - wall.min.z;
    const cx = (wall.min.x + wall.max.x) * 0.5;
    const cz = (wall.min.z + wall.max.z) * 0.5;
    staticRenderItems.push({
      mesh: renderer.uploadMesh(createBoxMesh(w, h, d, [1, 1, 1], Math.max(1, Math.round(d / 8)))),
      texture: textures.concreteWall,
      worldMatrix: makeTransform(cx, h * 0.5, cz),
      tint: [0.82, 0.84, 0.86, 1],
      boundingCenter: { x: cx, y: h * 0.5, z: cz },
      boundingScale: 1.2,
    });
    baseStaticColliders.push(wall);
  }

  // 10. Elevated 'L' Transit Steel Viaduct Loop & Animated 3-Car 'L' Train
  const elMinX = -134;
  const elMaxX = 136;
  const elMinZ = -134;
  const elMaxZ = 44;
  const elSpanX = elMaxX - elMinX;
  const elSpanZ = elMaxZ - elMinZ;
  const elY = 7.4;

  const girderEW = renderer.uploadMesh(createBoxMesh(elSpanX + 4, 0.9, 3.6, [0.36, 0.4, 0.46], 18));
  const girderNS = renderer.uploadMesh(createBoxMesh(3.6, 0.9, elSpanZ + 4, [0.36, 0.4, 0.46], 18));
  const pillarMesh = renderer.uploadMesh(createBoxMesh(1.3, elY - 0.3, 1.3, [0.32, 0.36, 0.42], 2));

  const addGirder = (mesh: GPUMesh, cx: number, cz: number): void => {
    staticRenderItems.push({
      mesh,
      texture: textures.concreteWall,
      worldMatrix: makeTransform(cx, elY, cz),
      tint: [0.85, 0.9, 0.95, 1],
      boundingCenter: { x: cx, y: elY, z: cz },
      boundingScale: 1.5,
    });
  };
  addGirder(girderEW, (elMinX + elMaxX) * 0.5, elMinZ);
  addGirder(girderEW, (elMinX + elMaxX) * 0.5, elMaxZ);
  addGirder(girderNS, elMinX, (elMinZ + elMaxZ) * 0.5);
  addGirder(girderNS, elMaxX, (elMinZ + elMaxZ) * 0.5);

  const pillarCoords: Array<[number, number]> = [
    [elMinX, elMinZ],
    [elMaxX, elMinZ],
    [elMinX, elMaxZ],
    [elMaxX, elMaxZ],
    [-44, elMinZ],
    [46, elMinZ],
    [-44, elMaxZ],
    [46, elMaxZ],
    [elMinX, -45],
    [elMaxX, -45],
  ];
  for (const [px, pz] of pillarCoords) {
    staticRenderItems.push({
      mesh: pillarMesh,
      texture: textures.concreteWall,
      worldMatrix: makeTransform(px, (elY - 0.3) * 0.5, pz),
      tint: [0.82, 0.86, 0.92, 1],
      boundingCenter: { x: px, y: elY * 0.5, z: pz },
      boundingScale: 1.2,
    });
    baseStaticColliders.push({
      kind: 'box',
      min: { x: px - 0.7, y: 0, z: pz - 0.7 },
      max: { x: px + 0.7, y: elY, z: pz + 0.7 },
    });
  }

  // 3-Car Articulated Elevated Train
  const trainCarMesh = renderer.uploadMesh(createElevatedTrainCarMesh());
  const trainCars: RenderItem[] = [0, 1, 2].map(() => ({
    mesh: trainCarMesh,
    texture: textures.white,
    worldMatrix: makeTransform(elMinX, elY + 0.55, elMinZ),
    tint: [1, 1, 1, 1],
    boundingCenter: { x: elMinX, y: elY + 1.5, z: elMinZ },
    boundingScale: 1.4,
    reflectStrength: 0.25,
  }));
  staticRenderItems.push(...trainCars);

  // 11. Optional Circuit Race Roadblock Barriers (Only enabled in 'circuit' mode)
  const barrierSpecs: Array<{ x: number; z: number; w: number; d: number }> = [
    // Frame the Downtown Circuit Loop: x in [-210..-30], z in [-120..60]
    { x: -232, z: -120, w: 4, d: 22 },
    { x: -232, z: 60, w: 4, d: 22 },
    { x: -120, z: -144, w: 22, d: 4 },
    { x: -30, z: -144, w: 22, d: 4 },
    { x: -210, z: -144, w: 22, d: 4 },
    { x: -8, z: -120, w: 4, d: 22 },
    { x: -8, z: -30, w: 4, d: 22 },
    { x: -8, z: 60, w: 4, d: 22 },
    { x: -210, z: 82, w: 22, d: 4 },
    { x: -120, z: 82, w: 22, d: 4 },
    { x: -30, z: 82, w: 22, d: 4 },
  ];

  for (const bs of barrierSpecs) {
    const bMesh = renderer.uploadMesh(createBoxMesh(bs.w, 1.4, bs.d, [1, 1, 1], 4));
    circuitRenderItems.push({
      mesh: bMesh,
      texture: textures.rampHazard,
      worldMatrix: makeTransform(bs.x, 0.7, bs.z),
      tint: [1, 0.92, 0.85, 1],
      boundingCenter: { x: bs.x, y: 0.7, z: bs.z },
      boundingScale: 1.2,
    });
    circuitColliders.push({
      kind: 'box',
      min: { x: bs.x - bs.w * 0.5, y: 0, z: bs.z - bs.d * 0.5 },
      max: { x: bs.x + bs.w * 0.5, y: 1.5, z: bs.z + bs.d * 0.5 },
    });
  }

  // Build Spatial Hash Grid
  // Traffic signal heads: one on each corner of every junction. The NW/SE
  // corners face north-south traffic, the NE/SW corners east-west traffic.
  const roadNodes = buildRoadNodes(avenuesX, streetsZ);
  // The stunt deck sits on the Civic Stadium crossing: AI routes around it.
  closeBlockedRoadNodes(roadNodes, baseStaticColliders);
  const signalHeads: Array<{ node: CityRoadNode; axis: SignalAxis; x: number; z: number }> = [];
  for (const node of roadNodes) {
    if (!isSignalized(node)) continue;
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      const x = node.x + sx * SIGNAL_CORNER_OFFSET;
      const z = node.z + sz * SIGNAL_CORNER_OFFSET;
      signalHeads.push({ node, axis: sx * sz > 0 ? 'ns' : 'ew', x, z });
      baseStaticColliders.push({
        kind: 'box',
        min: { x: x - 0.2, y: 0, z: z - 0.2 },
        max: { x: x + 0.2, y: 6.8, z: z + 0.2 },
      });
    }
  }

  const activeStaticColliders: StaticCollider[] = [...baseStaticColliders];
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build(activeStaticColliders);

  // 12. Instanced Destructible City Props
  const crateMesh = renderer.uploadMesh(createBoxMesh(1.3, 1.3, 1.3, [1, 1, 1], 1));
  const barrelMesh = renderer.uploadMesh(createCylinderMesh(0.52, 0.52, 1.35, 10, [1, 1, 1]));
  const poleMesh = renderer.uploadMesh(createCylinderMesh(0.14, 0.22, 4.4, 8, [0.95, 0.78, 0.16]));
  const hydrantMesh = renderer.uploadMesh(createCylinderMesh(0.28, 0.34, 1.05, 8, [1, 1, 1]));

  const propSeeds: PropSeed[] = [];
  for (const ax of [-120, -30, 60, 148, 260]) {
    for (const sz of [-120, -30, 60, 150]) {
      propSeeds.push({ x: ax + 12.5, y: 0.52, z: sz + 12.5, kind: 'hydrant' });
    }
  }
  for (let z = -220; z <= 220; z += 45) {
    propSeeds.push({ x: -42, y: 2.2, z, kind: 'pole' });
    propSeeds.push({ x: -18, y: 2.2, z, kind: 'pole' });
    propSeeds.push({ x: 148 + 12, y: 2.2, z, kind: 'pole' });
    propSeeds.push({ x: 248, y: 2.2, z, kind: 'pole' });
  }
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4 - r; c++) {
      propSeeds.push({
        x: -120 + (c - (3 - r) * 0.5) * 1.45,
        y: 0.65 + r * 1.32,
        z: 185,
        kind: 'crate',
      });
      propSeeds.push({
        x: 245 + (c - (3 - r) * 0.5) * 1.45,
        y: 0.65 + r * 1.32,
        z: 60,
        kind: 'crate',
      });
    }
  }
  for (let i = 0; i < 6; i++) {
    propSeeds.push({ x: 158, y: 0.68, z: 48 + i * 4.8, kind: 'barrel' });
    propSeeds.push({ x: 226, y: 0.68, z: 48 + i * 4.8, kind: 'barrel' });
    propSeeds.push({ x: parkCx - 24 + (i - 2.5) * 2.2, y: 0.68, z: parkCz + 32, kind: 'barrel' });
  }

  const props: DynamicPropBody[] = [];
  const populateProps = (): void => {
    props.length = 0;
    for (let i = 0; i < propSeeds.length; i++) {
      const seed = propSeeds[i];
      const halfExtents =
        seed.kind === 'crate'
          ? { x: 0.65, y: 0.65, z: 0.65 }
          : seed.kind === 'barrel'
            ? { x: 0.52, y: 0.68, z: 0.52 }
            : seed.kind === 'hydrant'
              ? { x: 0.34, y: 0.52, z: 0.34 }
              : { x: 0.22, y: 2.2, z: 0.22 };

      const mass =
        seed.kind === 'crate' ? 68 : seed.kind === 'barrel' ? 92 : seed.kind === 'hydrant' ? 48 : 55;
      const radius =
        seed.kind === 'crate' ? 0.72 : seed.kind === 'barrel' ? 0.56 : seed.kind === 'hydrant' ? 0.45 : 0.4;

      props.push({
        id: i + 1,
        kind: seed.kind,
        position: vec3.create(seed.x, seed.y, seed.z),
        prevPosition: vec3.create(seed.x, seed.y, seed.z),
        rotation: quat.identity(),
        prevRotation: quat.identity(),
        velocity: vec3.create(0, 0, 0),
        angularVelocity: vec3.create(0, 0, 0),
        halfExtents,
        radius,
        mass,
        hitOnce: false,
        tint: [1, 1, 1, 1],
      });
    }
  };
  populateProps();
  const propGrid = new PropGrid(props);

  const crateBatch = renderer.createInstancedBatch(
    crateMesh,
    textures.crateWood,
    Math.max(1, propSeeds.filter((p) => p.kind === 'crate').length),
  );
  const barrelBatch = renderer.createInstancedBatch(
    barrelMesh,
    textures.barrelStripe,
    Math.max(1, propSeeds.filter((p) => p.kind === 'barrel').length),
  );
  const poleBatch = renderer.createInstancedBatch(
    poleMesh,
    textures.white,
    Math.max(1, propSeeds.filter((p) => p.kind === 'pole').length),
  );
  const hydrantBatch = renderer.createInstancedBatch(
    hydrantMesh,
    textures.hydrantRed,
    Math.max(1, propSeeds.filter((p) => p.kind === 'hydrant').length),
  );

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

  // 13. Traffic signals: post, housing and one lit lamp per head. The lamp
  // sits in the red, amber or green slot, so the state reads without colour.
  const signalBatch = renderer.createInstancedBatch(
    renderer.uploadMesh(createBoxMesh(1, 1, 1, [1, 1, 1])),
    textures.white,
    Math.max(1, signalHeads.length * 3),
  );
  const signalShown: Array<SignalLight | null> = signalHeads.map(() => null);
  const signalRot = quat.identity();
  const signalPos = vec3.create();
  const signalScale = vec3.create();
  const placeSignalPart = (
    index: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    tint: [number, number, number, number],
  ) => {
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

  // 13b. Zebra crosswalks over every paved road leg of every signalised junction.
  const inPark = (x: number, z: number) => Math.abs(x - parkCx) < parkW * 0.5 && Math.abs(z - parkCz) < parkD * 0.5;
  const crosswalks = cityCrosswalks(roadNodes, inPark);
  const stripeCenters: Array<{ x: number; z: number; alongX: boolean }> = [];
  for (const { span } of crosswalks) {
    const alongX = span.a.z === span.b.z;
    const cx = (span.a.x + span.b.x) * 0.5;
    const cz = (span.a.z + span.b.z) * 0.5;
    for (let k = -ZEBRA_STRIPES_HALF; k <= ZEBRA_STRIPES_HALF; k++) {
      const off = k * ZEBRA_STRIPE_PITCH_M;
      stripeCenters.push({ x: alongX ? cx + off : cx, z: alongX ? cz : cz + off, alongX });
    }
  }
  const crosswalkBatch = renderer.createInstancedBatch(
    renderer.uploadMesh(createBoxMesh(1, 1, 1, [1, 1, 1])),
    textures.white,
    Math.max(1, stripeCenters.length),
  );
  stripeCenters.forEach((st, i) => {
    vec3.set(signalPos, st.x, 0.035, st.z);
    if (st.alongX) vec3.set(signalScale, ZEBRA_STRIPE_WIDTH_M, 0.01, CROSSWALK_WIDTH_M);
    else vec3.set(signalScale, CROSSWALK_WIDTH_M, 0.01, ZEBRA_STRIPE_WIDTH_M);
    mat4.fromPositionQuatScale(tmpMat, signalPos, signalRot, signalScale);
    renderer.setInstanceTransform(crosswalkBatch, i, tmpMat, ZEBRA_TINT);
  });
  renderer.uploadInstancedBatch(crosswalkBatch, stripeCenters.length);

  // 14. Street Routing Waypoint Graph for Traffic, Police & Rival AI

  const roadGraph: CityRoadGraph = {
    nodes: roadNodes,
    crosswalks,
    loopWaypoints: [
      { x: -210, z: -120 },
      { x: -30, z: -120 },
      { x: -30, z: 60 },
      { x: -210, z: 60 },
    ],
  };

  const evalElLoopPoint = (distAlong: number): { x: number; z: number; yawRad: number } => {
    const perimeter = 2 * (elSpanX + elSpanZ);
    let d = ((distAlong % perimeter) + perimeter) % perimeter;
    if (d < elSpanX) {
      return { x: elMinX + d, z: elMinZ, yawRad: -Math.PI * 0.5 };
    }
    d -= elSpanX;
    if (d < elSpanZ) {
      return { x: elMaxX, z: elMinZ + d, yawRad: Math.PI };
    }
    d -= elSpanZ;
    if (d < elSpanX) {
      return { x: elMaxX - d, z: elMaxZ, yawRad: Math.PI * 0.5 };
    }
    d -= elSpanX;
    return { x: elMinX, z: elMaxZ - d, yawRad: 0 };
  };

  const cityWorld: CityWorld = {
    halfExtent,
    spatialGrid,
    staticColliders: activeStaticColliders,
    staticRenderItems,
    circuitRenderItems,
    circuitActive: false,
    props,
    propGrid,
    crateBatch,
    barrelBatch,
    poleBatch,
    hydrantBatch,
    signalBatch,
    crosswalkBatch,
    mapLayout: {
      halfExtent,
      avenuesX,
      streetsZ,
      blocks: mapBlocks,
      elLoopRect: { minX: elMinX, maxX: elMaxX, minZ: elMinZ, maxZ: elMaxZ },
    },
    roadGraph,
    drawbridgeAngleRad: 0,
    drawbridge: { x: riverX, z: 60, halfSpan: leafLength, width: leafWidth },
    river,
    drawbridgeOpenRatio: 0,
    trainPose: { x: elMinX, z: elMinZ, yawRad: -Math.PI * 0.5 },
    getSurfaceAt(x: number, z: number): SurfaceType {
      // Check river first (excluding bridges)
      if (x >= riverX - riverW * 0.5 && x <= riverX + riverW * 0.5) {
        const onFixedBridge = z >= -130 && z <= -110;
        // While the leaves are still ramps the crossing is deck; once they stand up it is open water.
        const onDrawbridge = z >= 50 && z <= 70 && !isDrawbridgeBlocking(cityWorld.drawbridgeOpenRatio);
        if (onFixedBridge || onDrawbridge) {
          return 'asphalt';
        }
        return 'water';
      }
      // Check Central Park grass
      for (let i = 0; i < parkLawns.length; i++) {
        const l = parkLawns[i];
        if (x >= l.x0 && x <= l.x1 && z >= l.z0 && z <= l.z1) return 'grass';
      }
      // Check sidewalks
      for (let i = 0; i < sidewalkRects.length; i++) {
        const r = sidewalkRects[i];
        if (x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) {
          return 'sidewalk';
        }
      }
      return 'asphalt';
    },
    setCircuitMode(active: boolean): void {
      if (cityWorld.circuitActive === active) return;
      cityWorld.circuitActive = active;
      activeStaticColliders.length = 0;
      activeStaticColliders.push(...baseStaticColliders);
      if (active) {
        activeStaticColliders.push(...circuitColliders);
      }
      spatialGrid.build(activeStaticColliders);
    },
    updateDynamicWorld(elapsedTime: number): void {
      updateSignals(elapsedTime);
      // 1. Waterfront drawbridge cycle (drawbridge.ts): low leaves are ramps, raised ones a wall.
      const openRatio = drawbridgeOpenRatio(elapsedTime);
      const angle = drawbridgeAngleRad(openRatio);
      cityWorld.drawbridgeAngleRad = angle;
      cityWorld.drawbridgeOpenRatio = openRatio;
      poseDrawbridgeColliders(drawbridgeCols, openRatio, riverX, leafLength);

      const halfLeaf = leafLength * 0.5;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);

      const wHingeX = riverX - leafLength;
      const wCx = wHingeX + halfLeaf * cosA;
      const wCy = 0.25 + halfLeaf * sinA;
      quat.fromAxisAngle(leafQ, LEAF_AXIS, angle);
      vec3.set(leafPos, wCx, wCy, 60);
      mat4.fromPositionQuatScale(westLeafItem.worldMatrix, leafPos, leafQ, LEAF_SCALE);
      vec3.set(westLeafItem.boundingCenter, wCx, wCy, 60);

      const eHingeX = riverX + leafLength;
      const eCx = eHingeX - halfLeaf * cosA;
      quat.fromAxisAngle(leafQ, LEAF_AXIS, -angle);
      vec3.set(leafPos, eCx, wCy, 60);
      mat4.fromPositionQuatScale(eastLeafItem.worldMatrix, leafPos, leafQ, LEAF_SCALE);
      vec3.set(eastLeafItem.boundingCenter, eCx, wCy, 60);

      // 2. Elevated 'L' 3-Car Train Animation
      const trainDist = elapsedTime * 22;
      for (let c = 0; c < trainCars.length; c++) {
        const pose = evalElLoopPoint(trainDist - c * 15.2);
        const carQ = quat.identity();
        quat.fromEulerYXZ(carQ, pose.yawRad, 0, 0);
        mat4.fromPositionQuatScale(trainCars[c].worldMatrix, { x: pose.x, y: elY + 0.55, z: pose.z }, carQ, {
          x: 1,
          y: 1,
          z: 1,
        });
        vec3.set(trainCars[c].boundingCenter, pose.x, elY + 1.5, pose.z);
        if (c === 0) {
          cityWorld.trainPose = pose;
        }
      }
    },
    updatePropInstances,
    resetProps: () => {
      populateProps();
      propGrid.rebuild();
    },
  };

  return cityWorld;
}
