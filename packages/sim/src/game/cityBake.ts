import { runSteps, type Steps } from '../engine/steps';
import {
  ContentCatalog,
  ContentFormat,
  GroundSurface,
  Level,
  LevelEntity,
  Material,
  StructurePrefab,
  SurfaceMaterialID,
} from '@metro/content';
import {
  EdgeExit,
  ElevatedEdgeExit,
  findEdgeExits,
  findElevatedEdgeExits,
  findGroundBoundaryStubs,
} from './edgeExits';
import {
  createBoxCollider,
  createRampCollider,
  PropKind,
  StaticBoxCollider,
  StaticCollider,
  SurfaceType,
} from '../engine/physics';
import { PackedWalls } from '../engine/packedWalls';
import type { SlabSurface } from '../engine/slabSurface';
import { Crosswalk, CROSSWALK_WIDTH_M, roadCrosswalks } from './crosswalks';
import { leadsIn, planSignals } from './signalPlans';
import { farSpot, isWaitedOn, KeptClear, LitCrossings } from './farLights';
import { onPlainRoad } from './plainRoad';
import { STREET_RULES } from './content/streetRules';
import { bareEnds, liesOn, type StopLine, stopLines } from './roadMarkings';
import { Approach, approachKey, junctionApproaches, type JunctionLegRoad, junctionRoads, MOUTH_TO_STOP_M, roomToWait } from './junctions';
import { bridgeRails, createDrawbridgeRails, createDrawbridgeWalls, DrawbridgeColliders, isDrawbridgeBlocking, partsOf } from './drawbridge';
import { quayWalls, RespawnPose, RiverLayout, riverRespawn } from './river';
import { BoxGrid } from './boxGrid';
import { closeBlockedRoadNodes } from './roadRoute';
import { isSignalized, type SignalPlan } from './trafficRules';
import { markTrafficDirections } from './oneWay';
import { markDoubleTurns, markMetLanes } from './turnLanes';
import { hexToRgb } from './vehicles';
import type { ShortcutWays } from './shortcutRoads';
import { layShortcuts, type Shortcut } from './shortcuts';
import { DECK_OPEN_FROM_M, type DeckWall } from './deckWalls';
import { DeckWedge, WedgeIndex } from './deckWedges';
import { roundDeckBends } from './deckBends';
import { type DeckRibbons, easeDeckWidths } from './deckRibbon';
import type { PadOutline } from './padOutline';
import { roadDeckSteps, barrierInRoad, DeckJoins, DeckPadRail, DeckPillar, DeckRailSpan, createRailCollider, deckHeightAt, waterBridgeRails, RAIL_COL_W, RAIL_VIS_W } from './roadDecks';
import { AreaIndex, areaPolygon, AreaPolygon, channelPolygons, Polygon } from './areas';
import { addRoadPaths, annotateRoadGraphEdges, CityRoadEdge, coversPoint, distanceToEdge, edgeHeightAt, edgesFromNodes, DECK_MIN_Y_M, edgesNear, isDeckEdge, markFreewayJunctions } from './roadNetwork';
import {
  ElevationGrid,
  generateTrackSweep,
  resolvePaintedSurface,
  SurfaceZoneSpec,
  TrackSweepResult,
} from './trackSweep';

/*
 * The bake turns a level file into the static data the simulation runs on:
 * the road graph, colliders, drive surfaces, breakable props and the minimap
 * layout. It touches no GPU or DOM, so a headless server or a test can bake a
 * level exactly as the game does. `cityBuilder.ts` then builds the visuals
 * from the same bake.
 */

export type RGBA = [number, number, number, number];

export interface CityBlockRect {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  kind: 'building' | 'park' | 'water' | 'bridge' | 'deck' | 'plaza';
  color: string;
  /** Turned about its centre (as the building's mesh is); missing for an unturned rect. */
  yawRad?: number;
  /** What it is made of, so a theme can recolour it on the minimap. */
  material?: Material;
}

export interface CityRoadNode {
  id: number;
  x: number;
  z: number;
  neighbors: number[];
  /** On a network with one-way roads: the neighbours traffic may drive on to, and cops on patrol (`oneWay.ts`). */
  trafficOut?: number[];
  patrolOut?: number[];
  /** The neighbours whose road has two lanes that both turn here (`turnLanes.ts`). */
  doubleTurns?: number[];
  /**
   * How the junction is turned, radians (0: its roads run north-south and
   * east-west). Signals, crosswalks and which way counts as "along" use it.
   */
  axisRad?: number;
  /** Height of the road here, metres (missing: on the ground). */
  y?: number;
  /** No traffic lights here, however many roads meet (freeway merges, raised junctions). */
  noSignal?: boolean;
  /** The plan its lights follow, one object for all crossings of a group (`signalPlans.ts`); missing on a bare graph. */
  signals?: SignalPlan;
}

export interface CityRoadGraph {
  nodes: CityRoadNode[];
  /** Every stretch of road between junctions; tests that build a bare graph may leave this out. */
  edges?: CityRoadEdge[];
  /** Painted crosswalks; tests that build a bare graph may leave this out. */
  crosswalks?: Crosswalk[];
  /** The painted lines cars wait behind; missing on a bare graph. */
  stopLines?: StopLine[];
  /** The junction each stretch of road leads up to and where cars stop for it (`approachOf`); missing on a bare graph. */
  approaches?: ReadonlyMap<number, Approach>;
  /** Only on the roads with shortcuts (`roadsFor`): what is known of those. */
  ways?: ShortcutWays;
}

export interface CityMapLayout {
  halfExtent: number;
  avenuesX: number[];
  streetsZ: number[];
  /** Roads laid from level paths, as [ax, az, bx, bz, width] (the grid's are avenuesX/streetsZ). */
  pathRoads: Array<[number, number, number, number, number]>;
  /** Raised roads (freeways and ramps), the same way: drawn over the buildings' footprints. */
  deckRoads: Array<[number, number, number, number, number]>;
  blocks: CityBlockRect[];
  /** Water, parks and plazas of any shape, as outlines (rect ones are `blocks`). */
  areas: MapArea[];
  /** Bridges where roads cross water of any shape, as [ax, az, bx, bz, width]. */
  bridgeRoads: Array<[number, number, number, number, number]>;
  /** Credit for the map data (e.g. OpenStreetMap's), shown under the minimap. */
  attribution?: string;
  /** The elevated rail loop, or null for a level without one. */
  elLoopRect: { minX: number; maxX: number; minZ: number; maxZ: number } | null;
}

/** An area of any shape on the map. */
export interface MapArea {
  kind: 'water' | 'park' | 'plaza';
  points: Polygon;
  color: string;
  material: Material;
}

/** A bridge where a road runs over water of any shape: a flat deck with crash barriers. */
export interface WaterBridge {
  /** Centre of the deck. */
  x: number;
  z: number;
  lengthM: number;
  widthM: number;
  /** Turned as the road runs (a ramp collider's yaw: 0 runs along z). */
  yawRad: number;
}

export interface GroundRect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

/** One placed structure (building, landmark, ramp, static prop), ready to collide and draw. */
export interface StaticPiece {
  /** Procedural mesh builder named by the prefab: `box`, `ramp`, `fountain`. */
  builder: string;
  material: Material;
  tint: RGBA;
  /** Centre of the footprint, at the base. */
  x: number;
  y: number;
  z: number;
  /** `[width, height, depth]` in metres. */
  size: readonly [number, number, number];
  yawRad: number;
  /** Present only while a circuit race runs. */
  circuitOnly: boolean;
}

/** A breakable prop at rest, before physics takes over. */
export interface PropSeed {
  kind: PropKind;
  x: number;
  y: number;
  z: number;
  halfExtents: { x: number; y: number; z: number };
  mass: number;
  radius: number;
}

export interface SignalHead {
  node: CityRoadNode;
  /** The neighbour whose road it is for. */
  from: number;
  x: number;
  z: number;
  yawRad?: number;
  /** It stands on its drivers' left: its arm reaches the other way, over the road. */
  left?: boolean;
  /** The second light of its road, across the crossing (`farLights.ts`). */
  far?: boolean;
}

export interface BridgeDeck {
  x: number;
  z: number;
  lengthM: number;
  widthM: number;
}

export interface DrawbridgeLayout {
  /** Leaves are hinged at x ± halfSpan on the street at z. */
  x: number;
  z: number;
  halfSpan: number;
  width: number;
}

export interface TransitLoop {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  heightM: number;
  /** Every pillar, corners first. */
  pillars: Array<[number, number]>;
  train: { cars: number; speedMs: number; carSpacingM: number };
}

/** What only drawing the city needs. Whoever has drawn it, or never will, can let it go. */
export interface CityLooks {
  /** The pillars under them. */
  deckPillars: DeckPillar[];
  /** Exposed raised bend/junction perimeter barriers matching box colliders 1:1. */
  deckPadRails: DeckPadRail[];
  /** Walls round the spaces under raised roads that are too low for a vehicle, drawn and solid. */
  deckWalls: readonly DeckWall[];
  /** The raised roads' own side rails. */
  deckSideRails: ReadonlyMap<CityRoadEdge, readonly DeckRailSpan[]>;
  /** The shape of each raised road, drawn and solid. */
  deckRibbons: DeckRibbons;
  /** How many metres at the two ends of a stretch of road (`a` first) are paved without lines; those not in here are lined all along. */
  bareEnds: ReadonlyMap<CityRoadEdge, readonly [number, number]>;
}

export interface CityBake {
  /** Null once it was let go (`forgetLooks`). */
  looks: CityLooks | null;
  levelId: string;
  halfExtent: number;
  avenuesX: number[];
  streetsZ: number[];
  roadGraph: CityRoadGraph;
  /** Ways across open ground for racers and chasing cops, apart from the roads (`roadsFor`). */
  shortcuts: Shortcut[];
  /** The roads laid from level paths on the ground: drawn as their own strips, and road surface wherever they run. */
  pathEdges: CityRoadEdge[];
  /** Roads up on decks (freeways and their ramps): drawn as raised slabs, driven on through their colliders. */
  deckEdges: CityRoadEdge[];
  /** The slab at each raised junction and bend, as corners round its node. */
  deckPads: ReadonlyMap<number, PadOutline>;
  /** The top of each of those slabs, which follows its roads. */
  deckSlabs: ReadonlyMap<number, SlabSurface>;
  /** Slopes beside the higher of two raised roads that part, drawn and solid. */
  deckWedges: readonly DeckWedge[];
  deckWedgeIndex: WedgeIndex;
  signalHeads: SignalHead[];
  /** Plans for lights that the level asks for and that would not be safe, or cannot be: the crossing keeps its own. */
  signalFaults: string[];
  /** Paved ground (sidewalks and plazas). */
  pavedRects: GroundRect[];
  /** Grass areas as placed, before roads are cut out of them. */
  grassAreas: GroundRect[];
  /** Grass actually laid: each area minus the roads that cross it. */
  lawns: GroundRect[];
  /** Grass and paving of any shape (rect ones are `grassAreas` / `pavedRects`). */
  grassPolys: AreaIndex;
  pavedPolys: AreaIndex;
  /** Water of any shape: seas, lakes, winding rivers (the straight harbour river is `river`). */
  water: AreaIndex;
  /** Where ground roads cross that water. */
  waterBridges: WaterBridge[];
  /** Every road on the ground, grid and paths alike: what a bridge or a road through a park is. */
  groundEdges: CityRoadEdge[];
  /**
   * The sidewalk either side of each street drawn as a path (not freeways): the
   * same stretches, `SIDEWALK_M` wider. Grid roads have their blocks' paving instead.
   */
  sidewalkEdges: CityRoadEdge[];
  /** Dead ends at the map edge: roads that go on out of town (`edgeExits.ts`). */
  edgeExits: EdgeExit[];
  /** All ground boundary road stubs before exit deduplication, so visuals fill every interior border gap. */
  groundBoundaryStubs: EdgeExit[];
  /** Elevated highway dead-ends near the border wall, extended to a border roadblock barrier. */
  elevatedEdgeExits: ElevatedEdgeExit[];
  pieces: StaticPiece[];
  river: RiverLayout | null;
  bridges: BridgeDeck[];
  drawbridge: DrawbridgeLayout | null;
  /** Posed every step by the drawbridge cycle; among `walls`. */
  drawbridgeColliders: DrawbridgeColliders | null;
  transit: TransitLoop | null;
  /** Colliders present in every mode. */
  walls: PackedWalls;
  /** Extra colliders while a circuit race runs. */
  circuitColliders: StaticBoxCollider[];
  props: PropSeed[];
  mapLayout: CityMapLayout;
  /** Houdini-style procedural spline sweeps for banked/cambered/kerbed/guardrailed roads. */
  trackSweeps: TrackSweepResult[];
  /** Authored friction/surface override zones from `level.surfaceZones`. */
  surfaceZones?: SurfaceZoneSpec[];
  /** Optional LiDAR / DEM elevation grid from `level.elevation`. */
  elevation?: ElevationGrid;
}

/** The squares in which walls are looked up, m. Another size gives them in another order, and recorded runs would not hold up. */
const WALL_CELL_M = 36;

/** What is only for drawing the city, of a bake that still has it. */
export function looksOf(bake: Pick<CityBake, 'looks' | 'levelId'>): CityLooks {
  if (!bake.looks) throw new Error(`The looks of "${bake.levelId}" were let go: bake it again to draw it`);
  return bake.looks;
}

/** Lets go of what is only for drawing: a server does so at once, the game once its city is drawn. */
export function forgetLooks(bake: CityBake): CityBake {
  bake.looks = null;
  return bake;
}

/** Half the width of every avenue and street (roads are 20 m wide). */
export const ROAD_HALF_WIDTH_M = 10;
/** Curb setback from road edge for signal poles, metres. */
const SIGNAL_CURB_CLEARANCE_M = 1.65;
/** Where the pavement has room the post stands further in, out of the way of cars that cut the corner. */
const SIGNAL_CURB_CLEARANCES_M = [3.2, SIGNAL_CURB_CLEARANCE_M];
const SIGNAL_POST_HEIGHT_M = 6.8;
/** How far back from the junction a light may stand when its corner has no room. */
const SIGNAL_SET_BACK_M = 30;
/** Where the lamps over the road hang, from the post (the mesh in the client's `cityBuilder.ts`), m. */
export const SIGNAL_LAMP_OUT_M = 3.15;
/** They are at least this far ahead of the middle of a car that waits, and no more than this times as far aside as ahead. */
export const SIGNAL_AHEAD_M = 2.5;
export const SIGNAL_ASIDE = 2.5;
const signalPost = (x: number, z: number): StaticCollider => ({ kind: 'box', min: { x: x - 0.2, y: 0, z: z - 0.2 }, max: { x: x + 0.2, y: SIGNAL_POST_HEIGHT_M, z: z + 0.2 } });
/** A light serves a road whose drivers see it no more than 40 degrees from the side. */
const SIGNAL_FACES_COS = Math.cos((40 * Math.PI) / 180);
/** A fixed bridge deck runs from just under the road to this height. */
const BRIDGE_DECK_TOP_M = 0.6;
/** Drawbridge leaves are drawn and posed from this height. */
const DRAWBRIDGE_DECK_Y = 0.25;

const MATERIAL_MAP_COLOR: Partial<Record<Material, string>> = {
  glass: '#475569',
  brick: '#7c3f2f',
  limestone: '#8b8378',
};
const SURFACE_MAP: Partial<Record<GroundSurface, { kind: CityBlockRect['kind']; color: string; material: Material }>> = {
  grass: { kind: 'park', color: '#2e7d32', material: 'grass' },
  plaza: { kind: 'plaza', color: '#64748b', material: 'paving' },
};
const PROP_KINDS: Record<string, PropKind> = { crate: 'crate', barrel: 'barrel', pole: 'pole', hydrant: 'hydrant', barrier: 'barrier', cone: 'cone' };

/**
 * One road node per intersection, linked to its grid neighbours. Where a river
 * runs between two avenues, only the streets a crossing carries link across it.
 */
export function buildRoadNodes(
  avenuesX: readonly number[],
  streetsZ: readonly number[],
  river?: { x: number; crossings: ReadonlyArray<{ z0: number; z1: number }> },
): CityRoadNode[] {
  const roadNodes: CityRoadNode[] = [];
  const cols = avenuesX.length;
  const rows = streetsZ.length;
  const linked = (c: number, r: number): boolean => {
    if (!river) return true;
    const crossesRiver = (avenuesX[c] - river.x) * (avenuesX[c + 1] - river.x) < 0;
    return !crossesRiver || river.crossings.some((cr) => streetsZ[r] >= cr.z0 && streetsZ[r] <= cr.z1);
  };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const id = r * cols + c;
      const neighbors: number[] = [];
      if (c > 0 && linked(c - 1, r)) neighbors.push(id - 1);
      if (c < cols - 1 && linked(c, r)) neighbors.push(id + 1);
      if (r > 0) neighbors.push(id - cols);
      if (r < rows - 1) neighbors.push(id + cols);
      roadNodes.push({ id, x: avenuesX[c], z: streetsZ[r], neighbors });
    }
  }
  return roadNodes;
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

const rectOf = ([x0, z0, x1, z1]: readonly [number, number, number, number]): GroundRect => ({ x0, x1, z0, z1 });
const inRect = (r: GroundRect, x: number, z: number) => x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1;
const rgba = (hex: string | undefined): RGBA => (hex ? [...hexToRgb(hex), 1] : [1, 1, 1, 1]);

/** Where the river's banks stay open: under each fixed bridge and drawbridge. */
function riverCrossings(entities: readonly LevelEntity[]): Array<{ z0: number; z1: number }> {
  const out: Array<{ z0: number; z1: number }> = [];
  for (const e of entities) {
    if (e.kind === 'bridge' || e.kind === 'drawbridge') out.push({ z0: e.at[1] - e.widthM * 0.5, z1: e.at[1] + e.widthM * 0.5 });
  }
  return out;
}

/** The level's road nodes before any junction is closed (what `bakeLevel` starts from). */
export function levelRoadNodes(level: Level): CityRoadNode[] {
  return levelRoadNetwork(level).nodes;
}

/** The level's road junctions and the roads between them: the grid's, then its paths laid over it. */
export function levelRoadNetwork(level: Level): { nodes: CityRoadNode[]; edges: CityRoadEdge[] } {
  const river = level.entities.find((e) => e.kind === 'river');
  const { avenuesX, streetsZ } = levelGrid(level);
  const nodes =
    avenuesX.length > 0 && streetsZ.length > 0
      ? buildRoadNodes(avenuesX, streetsZ, river?.kind === 'river' ? { x: river.x, crossings: riverCrossings(level.entities) } : undefined)
      : [];
  const edges = edgesFromNodes(nodes, ROAD_HALF_WIDTH_M);
  addRoadPaths(nodes, edges, level.roads.paths ?? []);
  roundDeckBends(nodes, edges);
  markFreewayJunctions(nodes, edges);
  easeDeckWidths(nodes, edges.filter((e) => isDeckEdge(nodes, e)));
  annotateRoadGraphEdges(nodes, edges);
  return { nodes, edges };
}

/** The level's straight grid, empty when it has none (a city of paths only). */
export function levelGrid(level: { roads: { grid?: { avenuesX: number[]; streetsZ: number[] } } }): { avenuesX: number[]; streetsZ: number[] } {
  return { avenuesX: [...(level.roads.grid?.avenuesX ?? [])], streetsZ: [...(level.roads.grid?.streetsZ ?? [])] };
}

/** The north-south roads either side of the river, where a car that went in is put back. */
function bankRoads(level: Level, riverX: number): { westRoadX: number; eastRoadX: number } {
  const { avenuesX } = levelGrid(level);
  const xs = avenuesX.length > 0 ? avenuesX : levelRoadNetwork(level).nodes.map((n) => n.x);
  const west = xs.filter((x) => x < riverX);
  const east = xs.filter((x) => x > riverX);
  return {
    westRoadX: west.length > 0 ? Math.max(...west) : riverX - 40,
    eastRoadX: east.length > 0 ? Math.min(...east) : riverX + 40,
  };
}

/**
 * Bakes a level. Every structure it places must be in the catalog (the
 * catalog's reference check reports one that is not); a missing one throws.
 * Returns fresh objects each call, so two worlds never share mutable colliders.
 */
export function bakeLevel(level: Level, catalog: ContentCatalog): CityBake {
  return runSteps(bakeLevelSteps(level, catalog));
}

/** `bakeLevel`, with places to take a break. */
export function* bakeLevelSteps(level: Level, catalog: ContentCatalog): Steps<CityBake> {
  const halfExtent = level.bounds.halfExtent;
  const { avenuesX, streetsZ } = levelGrid(level);
  const baseColliders: StaticCollider[] = [];
  const circuitColliders: StaticBoxCollider[] = [];
  const blocks: CityBlockRect[] = [];
  const pavedRects: GroundRect[] = [];
  const grassAreas: GroundRect[] = [];
  const pieces: StaticPiece[] = [];
  const props: PropSeed[] = [];
  const bridges: BridgeDeck[] = [];
  const grassPolys: AreaPolygon[] = [];
  const pavedPolys: AreaPolygon[] = [];
  const waterPolys: AreaPolygon[] = [];
  const areas: MapArea[] = [];
  let river: RiverLayout | null = null;
  let drawbridge: DrawbridgeLayout | null = null;
  let drawbridgeColliders: DrawbridgeColliders | null = null;
  let transit: TransitLoop | null = null;

  const structure = (id: string): StructurePrefab => {
    const prefab = catalog.get(ContentFormat.Structure, id);
    if (!prefab) throw new Error(`Level "${level.id}" places unknown structure "${id}"`);
    return prefab;
  };

  for (const e of level.entities) {
    switch (e.kind) {
      case 'river': {
        river = {
          x: e.x,
          width: e.widthM,
          crossings: riverCrossings(level.entities),
          halfLength: halfExtent,
          ...bankRoads(level, e.x),
        };
        blocks.push({ x: e.x, z: 0, w: e.widthM, d: halfExtent * 2, h: 0, kind: 'water', color: '#1d4ed8', material: 'water' });
        break;
      }
      case 'water': {
        const polys = 'points' in e ? [e.points] : channelPolygons(e.line, e.widthM);
        for (const p of polys) {
          waterPolys.push(areaPolygon(p));
          areas.push({ kind: 'water', points: p, color: '#1d4ed8', material: 'water' });
        }
        break;
      }
      case 'ground': {
        if ('points' in e) {
          const poly = areaPolygon(e.points);
          (e.surface === 'grass' ? grassPolys : pavedPolys).push(poly);
          const map = SURFACE_MAP[e.surface];
          if (map) areas.push({ kind: map.kind === 'park' ? 'park' : 'plaza', points: e.points, color: map.color, material: map.material });
          break;
        }
        const rect = rectOf(e.rect);
        if (e.surface === 'grass') grassAreas.push(rect);
        else pavedRects.push(rect);
        const map = SURFACE_MAP[e.surface];
        if (map) {
          blocks.push({
            x: (rect.x0 + rect.x1) * 0.5,
            z: (rect.z0 + rect.z1) * 0.5,
            w: rect.x1 - rect.x0,
            d: rect.z1 - rect.z0,
            h: 0,
            ...map,
          });
        }
        break;
      }
      case 'bridge': {
        const [x, z] = e.at;
        bridges.push({ x, z, lengthM: e.lengthM, widthM: e.widthM });
        baseColliders.push({
          kind: 'box',
          min: { x: x - e.lengthM * 0.5, y: -0.2, z: z - e.widthM * 0.5 },
          max: { x: x + e.lengthM * 0.5, y: BRIDGE_DECK_TOP_M, z: z + e.widthM * 0.5 },
        });
        baseColliders.push(...bridgeRails(x - e.lengthM * 0.5, x + e.lengthM * 0.5, z, e.widthM, BRIDGE_DECK_TOP_M));
        blocks.push({ x, z, w: e.lengthM, d: e.widthM, h: 0, kind: 'bridge', color: '#cbd5e1' });
        break;
      }
      case 'drawbridge': {
        const [x, z] = e.at;
        const leaf = e.leafLengthM;
        drawbridge = { x, z, halfSpan: leaf, width: e.widthM };
        drawbridgeColliders = {
          westRamp: createRampCollider(x - leaf * 0.5, DRAWBRIDGE_DECK_Y, z, e.widthM, 0.25, leaf, -Math.PI * 0.5),
          eastRamp: createRampCollider(x + leaf * 0.5, DRAWBRIDGE_DECK_Y, z, e.widthM, 0.25, leaf, Math.PI * 0.5),
          ...createDrawbridgeWalls(x, leaf, z, e.widthM),
          rails: createDrawbridgeRails(x, leaf, z, e.widthM),
        };
        baseColliders.push(...partsOf(drawbridgeColliders));
        // The deck plus a few metres of approach on each bank.
        blocks.push({ x, z, w: leaf * 2 + 6, d: e.widthM, h: 0, kind: 'bridge', color: '#f59e0b' });
        break;
      }
      case 'transit': {
        const [minX, minZ, maxX, maxZ] = e.rect;
        const pillars: Array<[number, number]> = [
          [minX, minZ],
          [maxX, minZ],
          [minX, maxZ],
          [maxX, maxZ],
          ...e.pillars.map(([px, pz]): [number, number] => [px, pz]),
        ];
        transit = { minX, maxX, minZ, maxZ, heightM: e.heightM, pillars, train: { ...e.train } };
        for (const [px, pz] of pillars) {
          baseColliders.push({
            kind: 'box',
            min: { x: px - 0.7, y: 0, z: pz - 0.7 },
            max: { x: px + 0.7, y: e.heightM, z: pz + 0.7 },
          });
        }
        break;
      }
      case 'building':
      case 'landmark':
      case 'ramp':
      case 'prop': {
        const prefab = structure(e.prefab);
        const size = e.size ?? prefab.size ?? [1, 1, 1];
        const count = e.repeat?.count ?? 1;
        const step = e.repeat?.step ?? [0, 0, 0];
        for (let i = 0; i < count; i++) {
          const x = e.at[0] + step[0] * i;
          const y = e.at[1] + step[1] * i;
          const z = e.at[2] + step[2] * i;
          const builder = prefab.mesh.type === 'procedural' ? prefab.mesh.builder : 'box';
          const propKind = PROP_KINDS[builder];
          if (prefab.breakable && propKind) {
            const half = { x: size[0] * 0.5, y: size[1] * 0.5, z: size[2] * 0.5 };
            props.push({
              kind: propKind,
              x,
              y: y + half.y,
              z,
              halfExtents: half,
              mass: prefab.breakable.mass,
              radius: prefab.breakable.radius ?? Math.hypot(half.x, half.z),
            });
            continue;
          }
          const circuitOnly = e.onlyIn === 'circuit';
          pieces.push({
            builder,
            material: prefab.material ?? 'concrete',
            tint: rgba(prefab.tint),
            x,
            y,
            z,
            size,
            yawRad: e.yawRad,
            circuitOnly,
          });
          if (prefab.collider === 'none') continue;
          const [w, h, d] = size;
          if (e.kind === 'ramp') {
            baseColliders.push(createRampCollider(x, y, z, w, h, d, e.yawRad));
            continue;
          }
          // Turned with its mesh: a building at any angle is solid where it stands.
          const box: StaticBoxCollider = createBoxCollider(x, y, z, w, h, d, e.yawRad ?? 0);
          if (circuitOnly) circuitColliders.push(box);
          else baseColliders.push(box);
          if (e.kind === 'building') {
            const material = prefab.material ?? 'concrete';
            const block: CityBlockRect = { x, z, w, d, h, kind: 'building', color: MATERIAL_MAP_COLOR[material] ?? '#8b8378', material };
            if (e.yawRad) block.yawRad = e.yawRad;
            blocks.push(block);
          }
        }
        break;
      }
      case 'marker':
      case 'zone':
        break;
    }
  }

  const finalRiver = river as RiverLayout | null;
  if (finalRiver) baseColliders.push(...quayWalls(finalRiver));

  yield { part: 'plan', done: 0.3 };
  const { nodes, edges } = levelRoadNetwork(level);
  yield { part: 'plan', done: 1 };
  const deckEdges = edges.filter((e) => isDeckEdge(nodes, e));
  const pathEdges = edges.filter((e) => e.path && !isDeckEdge(nodes, e));
  const groundEdges = edges.filter((e) => !isDeckEdge(nodes, e));
  const sidewalkEdges = pathEdges.filter((e) => !e.freeway).map((e) => ({ ...e, halfWidth: e.halfWidth + SIDEWALK_M }));
  const elevatedEdgeExits = findElevatedEdgeExits(nodes, edges, halfExtent, { belowM: DECK_OPEN_FROM_M, grade: STREET_RULES.exits.downGrade });
  const decks = yield* roadDeckSteps(nodes, edges, new Set(elevatedEdgeExits.map((x) => x.node)), elevatedEdgeExits);
  baseColliders.push(...decks.colliders);
  const groundBoundaryStubs = findGroundBoundaryStubs(nodes, edges, halfExtent);
  for (const ex of elevatedEdgeExits) {
    const segLen = Math.hypot(ex.edgeX - ex.x, ex.edgeZ - ex.z);
    if (segLen >= 0.5) {
      const yaw = Math.atan2(-ex.dirX, -ex.dirZ);
      baseColliders.push(
        createRampCollider(
          (ex.x + ex.edgeX) * 0.5,
          ex.y,
          (ex.z + ex.edgeZ) * 0.5,
          ex.halfWidth * 2,
          0,
          segLen + 2,
          yaw,
          true,
        ),
      );
      baseColliders.push(
        createBoxCollider(
          ex.edgeX,
          ex.y,
          ex.edgeZ,
          ex.halfWidth * 2,
          1.4,
          1.2,
          yaw,
        ),
      );
      // The rails drawn along it (`createDeckMeshes` in cityBuilder.ts), except where another road runs.
      const off = ex.halfWidth - RAIL_VIS_W + RAIL_COL_W * 0.5;
      for (const side of [-1, 1]) {
        const at = (t: number) => ({ x: ex.x + (ex.edgeX - ex.x) * t + ex.dirZ * off * side, z: ex.z + (ex.edgeZ - ex.z) * t - ex.dirX * off * side });
        const inRoad = [0, 0.25, 0.5, 0.75, 1].some((t) => [deckEdges, groundEdges].some((roads) => barrierInRoad(nodes, roads, null, at(t).x, at(t).z, ex.y, ex.node)));
        if (!inRoad) baseColliders.push(createRailCollider(-ex.dirZ * side, ex.dirX * side, at(0.5).x, ex.y - 0.35, at(0.5).z, RAIL_COL_W, 1.6, segLen + 0.3, yaw));
      }
    }
  }
  const trackSweeps: TrackSweepResult[] = [];
  for (const roadPath of level.roads.paths ?? []) {
    const needsSweep =
      Boolean(roadPath.bankDeg) ||
      Boolean(roadPath.camberDeg) ||
      (roadPath.kerbs !== undefined && roadPath.kerbs !== 'none') ||
      (roadPath.guardrails !== undefined && roadPath.guardrails !== 'none') ||
      Boolean(roadPath.terrainSkirt) ||
      Boolean(roadPath.surfaceId && roadPath.surfaceId !== 'dry_asphalt') ||
      Boolean(roadPath.scatter);
    if (!needsSweep) continue;
    const sweep = generateTrackSweep(roadPath, level.elevation, halfExtent);
    trackSweeps.push(sweep);
    for (const sp of sweep.scatteredProps) {
      const prefab = catalog.get(ContentFormat.Structure, sp.prefab);
      if (!prefab) continue;
      const size = prefab.size ?? [1, 1, 1];
      const builder = prefab.mesh.type === 'procedural' ? prefab.mesh.builder : 'box';
      const propKind = PROP_KINDS[builder];
      if (prefab.breakable && propKind) {
        const half = { x: size[0] * 0.5, y: size[1] * 0.5, z: size[2] * 0.5 };
        props.push({
          kind: propKind,
          x: sp.x,
          y: sp.y + half.y,
          z: sp.z,
          halfExtents: half,
          mass: prefab.breakable.mass,
          radius: prefab.breakable.radius ?? Math.hypot(half.x, half.z),
        });
      } else {
        pieces.push({
          builder,
          material: prefab.material ?? 'concrete',
          tint: rgba(prefab.tint),
          x: sp.x,
          y: sp.y,
          z: sp.z,
          size,
          yawRad: sp.yawRad,
          circuitOnly: false,
        });
      }
    }
  }
  yield { part: 'streets', done: 0 };
  const water = new AreaIndex(waterPolys);
  const waterBridges = bakeWaterBridges(nodes, groundEdges, water);
  for (const b of waterBridges) {
    // A flat deck at street level; the barriers down its sides keep cars on it over the water.
    baseColliders.push(createRampCollider(b.x, 0, b.z, b.widthM, 0, b.lengthM, b.yawRad));
  }
  baseColliders.push(...waterBridgeRails(nodes, groundEdges, waterBridges));
  // Junctions under something cars can't drive over (the stunt deck) close: AI routes around them.
  closeBlockedRoadNodes(nodes, baseColliders);
  yield { part: 'streets', done: 0.2 };

  // Traffic signal heads: placed on the actual curb corners formed by consecutive
  // ground legs at each signalized junction (skips missing T-junction legs and
  // avoids placing poles inside roadways, parks/grass, water, or building footprints).
  const grassIndex = new AreaIndex(grassPolys);
  const buildingBoxes = baseColliders.filter((c): c is StaticBoxCollider => c.kind === 'box' && c.max.y > 2.5);
  const SIGNAL_PAD_M = 0.5;
  const buildingGrid = new BoxGrid(buildingBoxes, SIGNAL_PAD_M);
  const inTallBox = (x: number, z: number): boolean => {
    const pad = SIGNAL_PAD_M;
    for (const b of buildingGrid.near(x, z)) {
      let px = x;
      let pz = z;
      if (b.turn) {
        const dx = x - b.turn.cx;
        const dz = z - b.turn.cz;
        px = dx * b.turn.cos - dz * b.turn.sin + b.turn.cx;
        pz = dx * b.turn.sin + dz * b.turn.cos + b.turn.cz;
      }
      if (px >= b.min.x - pad && px <= b.max.x + pad && pz >= b.min.z - pad && pz <= b.max.z + pad) return true;
    }
    return false;
  };
  const findGroundEdge = (a: number, b: number): CityRoadEdge | undefined =>
    groundEdges.find((e) => (e.a === a && e.b === b) || (e.b === a && e.a === b));

  const edgeExits = findEdgeExits(nodes, edges, halfExtent);
  markTrafficDirections(nodes, edges, [...edgeExits, ...elevatedEdgeExits].map((e) => e.node));
  markDoubleTurns(nodes, edges);
  markMetLanes(nodes, edges);

  const legRoads = junctionRoads(nodes, edges);
  let signalFaults = planSignals(nodes, legRoads, level.signals);
  yield { part: 'streets', done: 0.4 };
  const signalHeads: SignalHead[] = [];
  const signalPosts: StaticCollider[] = [];
  const postFits = (x: number, z: number): boolean => {
    if (water.covers(x, z) || (finalRiver !== null && Math.abs(x - finalRiver.x) <= finalRiver.width * 0.5 + 0.5)) return false;
    if (grassIndex.covers(x, z) || grassAreas.some((r) => inRect(r, x, z))) return false;
    if (edgesNear(nodes, groundEdges, x, z).some((e) => distanceToEdge(nodes, e, x, z) < e.halfWidth + 0.6)) return false;
    // Nor on a ramp, or up through a deck lower than its top.
    if (edgesNear(nodes, deckEdges, x, z).some((d) => distanceToEdge(nodes, d, x, z) < d.halfWidth + 0.6 && edgeHeightAt(nodes, d, x, z) < SIGNAL_POST_HEIGHT_M)) return false;
    return !inTallBox(x, z);
  };
  /** Takes down the lights `gone` picks, their posts with them. */
  const dropSignals = (gone: (h: SignalHead) => boolean): void => {
    for (let i = signalHeads.length - 1; i >= 0; i--) {
      if (!gone(signalHeads[i])) continue;
      signalHeads.splice(i, 1);
      baseColliders.splice(baseColliders.indexOf(signalPosts[i]), 1);
      signalPosts.splice(i, 1);
    }
  };
  const addSignalHead = (node: CityRoadNode, from: number, x: number, z: number, yawRad: number): void => {
    const road = legRoads.get(node.id)?.find((r) => r.to === from);
    const left = road !== undefined && (x - node.x) * road.uz - (z - node.z) * road.ux < 0;
    signalHeads.push({ node, from, x, z, yawRad, ...(left ? { left } : {}) });
    const post = signalPost(x, z);
    signalPosts.push(post);
    baseColliders.push(post);
  };
  /** Whether those who come by this road look at the light's front. */
  const facesRoad = (h: Pick<SignalHead, 'yawRad'>, road: Readonly<{ ux: number; uz: number }>): boolean => Math.sin(h.yawRad ?? 0) * road.ux + Math.cos(h.yawRad ?? 0) * road.uz > SIGNAL_FACES_COS;
  const samePhase = (node: CityRoadNode, a: number, b: number): boolean => node.signals?.phaseOf[approachKey(a, node.id)] === node.signals?.phaseOf[approachKey(b, node.id)];
  /** Whether a driver who waits on this road sees the light past the stop line, not beside or behind the car. */
  const sees = (road: Readonly<JunctionLegRoad>, h: Pick<SignalHead, 'x' | 'z' | 'yawRad' | 'left'>): boolean => {
    const car = road.at(road.mouthM + MOUTH_TO_STOP_M);
    if (!car) return false;
    const lampM = h.left ? SIGNAL_LAMP_OUT_M : -SIGNAL_LAMP_OUT_M;
    const [dx, dz] = [h.x - car.x, h.z - car.z];
    const ahead = -(dx * car.ux + dz * car.uz);
    // From the middle of the lanes that come in.
    const aside = dx * car.uz - dz * car.ux + lampM - (road.edge.oneWay ? 0 : car.edge.halfWidth / 2);
    return ahead >= SIGNAL_AHEAD_M && Math.abs(aside) <= ahead * SIGNAL_ASIDE && facesRoad(h, car);
  };
  const waits = (road: Readonly<JunctionLegRoad>): boolean => leadsIn(road) && !road.joins && roomToWait(road);
  const placeSignals = (node: CityRoadNode): void => {
    const legs: Array<{ to: number; dirX: number; dirZ: number; angle: number; halfWidth: number; leadsIn: boolean }> = [];
    for (const nbrId of node.neighbors) {
      const nbr = nodes[nbrId];
      if (!nbr || (nbr.y ?? 0) > DECK_MIN_Y_M) continue;
      const dx = nbr.x - node.x;
      const dz = nbr.z - node.z;
      const len = Math.hypot(dx, dz);
      if (len < 1) continue;
      const dirX = dx / len;
      const dirZ = dz / len;
      const edge = findGroundEdge(node.id, nbrId);
      legs.push({
        to: nbrId,
        dirX,
        dirZ,
        angle: Math.atan2(dirX, dirZ),
        halfWidth: edge?.halfWidth ?? ROAD_HALF_WIDTH_M,
        leadsIn: !(edge?.oneWay && edge.a === node.id) && !legRoads.get(node.id)?.some((r) => r.joins && r.to === nbrId),
      });
    }
    legs.sort((a, b) => a.angle - b.angle);

    let cornerFree = false;
    for (let i = 0; legs.length >= 3 && i < legs.length; i++) {
      const eA = legs[i];
      const eB = legs[(i + 1) % legs.length];
      const gap = ((eB.angle - eA.angle) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
      // Skip straight-through sides of T-junctions (~180 deg) and overlapping edges.
      if (gap >= Math.PI * 0.92 || gap <= 0.25) continue;

      const nAx = eA.dirZ;
      const nAz = -eA.dirX;
      const nBx = -eB.dirZ;
      const nBz = eB.dirX;
      const det = nAx * nBz - nAz * nBx;
      for (const clearance of SIGNAL_CURB_CLEARANCES_M) {
        const rA = eA.halfWidth + clearance;
        const rB = eB.halfWidth + clearance;
        let px: number;
        let pz: number;
        if (Math.abs(det) > 0.18) {
          px = (rA * nBz - nAz * rB) / det;
          pz = (nAx * rB - rA * nBx) / det;
        } else {
          const midA = eA.angle + gap * 0.5;
          const r = Math.max(rA, rB);
          px = Math.sin(midA) * r;
          pz = Math.cos(midA) * r;
        }
        const dist = Math.hypot(px, pz) || 1;
        const reach = Math.min(26, Math.max(8.5, dist)) / dist;
        const x = node.x + px * reach;
        const z = node.z + pz * reach;
        if (!postFits(x, z)) continue;
        cornerFree = true;
        // Nobody comes by a road that traffic only leaves by: a light there would face away from everyone.
        if (eA.leadsIn) addSignalHead(node, eA.to, x, z, Math.atan2(eA.dirX, eA.dirZ));
        break;
      }
    }
    // Every road in needs a light that faces its drivers: with no room at the corner, or none there, a post beside the road
    // a little way back. (A small junction with no free corner at all is better off without: see below.)
    if (!cornerFree && node.neighbors.length < 4) return;
    for (const road of legRoads.get(node.id) ?? []) {
      if (!leadsIn(road) || road.joins) continue;
      // On a link too short to wait on nobody stops, so it needs none, unless the junction would have no light at all.
      if (!roomToWait(road) && signalHeads.some((h) => h.node === node)) continue;
      if (signalHeads.some((h) => h.node === node && samePhase(node, h.from, road.to) && (roomToWait(road) ? sees(road, h) : facesRoad(h, road)))) continue;
      // One of its own that nobody sees while they wait gives way to a better one.
      const poor = signalHeads.filter((h) => h.node === node && h.from === road.to);
      dropSignals((h) => poor.includes(h));
      // Toward the drivers who wait, also where the road bends just before.
      const wait = road.at(road.mouthM + MOUTH_TO_STOP_M) ?? road;
      const yaw = Math.atan2(wait.ux, wait.uz);
      const place = (cx: number, cz: number, ux: number, uz: number, off: number, seen = true): boolean => {
        const x = cx + uz * off;
        const z = cz - ux * off;
        if (!postFits(x, z) || (seen && roomToWait(road) && !sees(road, { x, z, yawRad: yaw, left: off < 0 }))) return false;
        addSignalHead(node, road.to, x, z, yaw);
        return true;
      };
      let placed = false;
      // Beside the road, short of the junction or just past it, where the driver looks ...
      for (let m = road.mouthM + 1; !placed && roomToWait(road) && m > -SIGNAL_SET_BACK_M; m--) {
        const spot = m > 0 ? road.at(m) : { x: node.x + road.ux * m, z: node.z + road.uz * m, ux: road.ux, uz: road.uz, edge: road.edge };
        if (!spot) continue;
        const off = spot.edge.halfWidth + SIGNAL_CURB_CLEARANCE_M;
        for (let more = 0; !placed && more <= 14; more += 2) placed = place(spot.x, spot.z, spot.ux, spot.uz, off + more) || place(spot.x, spot.z, spot.ux, spot.uz, -off - more);
      }
      if (!placed && poor.length > 0) {
        for (const h of poor) addSignalHead(node, h.from, h.x, h.z, h.yawRad!);
        placed = true;
      }
      // ... else wherever there is room.
      for (let m = road.mouthM + 1; !placed && m < road.mouthM + SIGNAL_SET_BACK_M; m++) {
        const spot = road.at(m);
        if (!spot) break;
        const off = spot.edge.halfWidth + SIGNAL_CURB_CLEARANCE_M;
        // On the drivers' right first, then across the road.
        placed = place(spot.x, spot.z, spot.ux, spot.uz, off, false) || place(spot.x, spot.z, spot.ux, spot.uz, -off, false);
      }
      // Else past the junction, in front of the drivers.
      for (let m = 6; !placed && m < SIGNAL_SET_BACK_M; m++) {
        const x = node.x - road.ux * m;
        const z = node.z - road.uz * m;
        for (let off = 0; !placed && off <= 14; off += 2) placed = place(x, z, road.ux, road.uz, off, false) || place(x, z, road.ux, road.uz, -off, false);
      }
    }
  }

  for (const node of nodes) {
    if (!isSignalized(node)) continue;
    yield { part: 'streets', done: 0.4 + (node.id / nodes.length) * 0.4 };
    placeSignals(node);
  }
  // A light nobody can see is none: there the side road gives way instead. Those it worked together with then need another plan.
  for (;;) {
    const at = new Map<number, SignalHead[]>();
    for (const h of signalHeads) (at.get(h.node.id) ?? at.set(h.node.id, []).get(h.node.id)!).push(h);
    const again = new Set<SignalPlan>();
    for (const [id, legs] of legRoads) {
      const node = nodes[id];
      if (!isSignalized(node) || !node.signals) continue;
      const heads = at.get(id) ?? [];
      if (legs.every((l) => !waits(l) || heads.some((h) => samePhase(node, h.from, l.to))) && (heads.length > 0 || legs.some((l) => l.joins))) continue;
      node.noSignal = true;
      again.add(node.signals);
    }
    if (again.size === 0) break;
    const redo = nodes.filter((n) => n.signals && again.has(n.signals));
    dropSignals((h) => redo.includes(h.node));
    signalFaults = planSignals(nodes, legRoads, level.signals);
    for (const n of redo) if (isSignalized(n)) placeSignals(n);
  }
  const approaches = junctionApproaches(nodes, edges, legRoads);
  yield { part: 'streets', done: 0.8 };
  annotateRoadGraphEdges(nodes, edges);
  yield { part: 'streets', done: 0.9 };
  // No zebra stripes across a road through a park.
  const lines = stopLines(nodes, legRoads);
  const crosswalks = roadCrosswalks(nodes, edges, legRoads, (x, z) => grassAreas.some((r) => inRect(r, x, z)) || grassIndex.covers(x, z) || water.covers(x, z)).filter((c) => !lines.some((l) => liesOn(l, c)));
  // Across the crossing, now that its paint is known.
  const { clearM, markerM, walkM } = STREET_RULES.signals.far;
  const keptClear = new KeptClear();
  for (const h of signalHeads) keptClear.add(h, h, clearM);
  for (const { span } of crosswalks) keptClear.add(span.a, span.b, CROSSWALK_WIDTH_M / 2 + clearM);
  for (const e of level.entities) if (e.kind === 'marker') keptClear.add({ x: e.at[0], z: e.at[2] }, { x: e.at[0], z: e.at[2] }, markerM);
  for (const [ax, az, bx, bz] of level.population.pedestrians?.paths ?? []) keptClear.add({ x: ax, z: az }, { x: bx, z: bz }, walkM);
  const litCrossings = new LitCrossings(nodes);
  const farGround = {
    lampOutM: SIGNAL_LAMP_OUT_M,
    // Most places are on a road or too near one: that is asked first.
    fits: (x: number, z: number, offRoadM: number): boolean =>
      !edgesNear(nodes, groundEdges, x, z).some((e) => distanceToEdge(nodes, e, x, z) < e.halfWidth + offRoadM) && !keptClear.covers(x, z) && postFits(x, z),
    hidden: (x0: number, z0: number, x1: number, z1: number): boolean => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      for (let m = 2; m < len; m += 2) {
        const [x, z] = [x0 + ((x1 - x0) * m) / len, z0 + ((z1 - z0) * m) / len];
        if (inTallBox(x, z) || edgesNear(nodes, deckEdges, x, z).some((d) => distanceToEdge(nodes, d, x, z) < d.halfWidth && edgeHeightAt(nodes, d, x, z) < SIGNAL_POST_HEIGHT_M + 1)) return true;
      }
      return false;
    },
  };
  let looked = 0;
  for (const legs of level.farLights === false ? [] : legRoads.values()) {
    for (const road of legs) {
      if (!isWaitedOn(road)) continue;
      if (++looked % 100 === 0) yield { part: 'streets', done: 0.9 + 0.05 * Math.min(1, looked / 1000) };
      const spot = farSpot(road, legs, litCrossings, farGround);
      if (typeof spot === 'string') continue;
      signalHeads.push({ node: road.node, from: road.to, x: spot.x, z: spot.z, yawRad: spot.yawRad, far: true, ...(spot.left ? { left: true } : {}) });
      baseColliders.push(signalPost(spot.x, spot.z));
      keptClear.add(spot, spot, clearM);
    }
  }
  yield { part: 'streets', done: 0.95 };
  const walls = yield* PackedWalls.steps(baseColliders, new Set(drawbridgeColliders ? partsOf(drawbridgeColliders) : []), WALL_CELL_M, 'streets', 0.95);
  const lawns = grassAreas.flatMap((r) => splitAroundRoads(r, avenuesX, streetsZ, ROAD_HALF_WIDTH_M));
  const loop = transit as TransitLoop | null;
  const shortcuts = layShortcuts({ nodes, edges }, level.roads.shortcuts ?? []).filter((s) => s !== null);

  return {
    levelId: level.id,
    looks: {
      deckPillars: decks.pillars,
      deckPadRails: decks.padRails,
      deckWalls: decks.walls,
      deckSideRails: decks.sideRails,
      deckRibbons: decks.ribbons,
      bareEnds: bareEnds(legRoads),
    },
    halfExtent,
    avenuesX,
    streetsZ,
    roadGraph: {
      nodes,
      edges,
      crosswalks,
      stopLines: lines,
      approaches,
    },
    shortcuts,
    pathEdges,
    deckEdges,
    deckPads: decks.pads,
    deckSlabs: decks.slabs,
    deckWedges: decks.wedges,
    deckWedgeIndex: new WedgeIndex(decks.wedges),
    signalHeads,
    signalFaults,
    pavedRects,
    grassAreas,
    lawns,
    grassPolys: grassIndex,
    pavedPolys: new AreaIndex(pavedPolys),
    water,
    waterBridges,
    groundEdges,
    sidewalkEdges,
    edgeExits,
    groundBoundaryStubs,
    elevatedEdgeExits,
    pieces,
    river: finalRiver,
    bridges,
    drawbridge,
    drawbridgeColliders,
    transit: loop,
    walls,
    circuitColliders,
    props,
    mapLayout: {
      halfExtent,
      avenuesX,
      streetsZ,
      pathRoads: pathEdges.map((e): [number, number, number, number, number] => [nodes[e.a].x, nodes[e.a].z, nodes[e.b].x, nodes[e.b].z, e.halfWidth * 2]),
      deckRoads: deckEdges.map((e): [number, number, number, number, number] => [nodes[e.a].x, nodes[e.a].z, nodes[e.b].x, nodes[e.b].z, e.halfWidth * 2]),
      blocks,
      areas,
      bridgeRoads: waterBridges.map((b): [number, number, number, number, number] => {
        const hx = -Math.sin(b.yawRad) * b.lengthM * 0.5;
        const hz = -Math.cos(b.yawRad) * b.lengthM * 0.5;
        return [b.x - hx, b.z - hz, b.x + hx, b.z + hz, b.widthM];
      }),
      ...(level.attribution ? { attribution: level.attribution } : {}),
      elLoopRect: loop ? { minX: loop.minX, maxX: loop.maxX, minZ: loop.minZ, maxZ: loop.maxZ } : null,
    },
    trackSweeps,
    ...(level.surfaceZones ? { surfaceZones: level.surfaceZones } : {}),
    ...(level.elevation ? { elevation: level.elevation } : {}),
  };
}

/**
 * What a wheel at (x, z) rolls on. Water wins inside the river except on a
 * bridge (the drawbridge only while its leaves are low enough to drive),
 * then grass on a lawn, then paving; everything else is road.
 */
/**
 * The height of the drivable ground at (x, z): a fixed bridge's deck, or the
 * street (0). Given the height `y` of what stands there, a road deck no more
 * than a step (`stepM`) above it counts too (a car on a freeway, not the street below).
 */
export function groundHeightAt(bake: Pick<CityBake, 'bridges' | 'deckEdges' | 'roadGraph' | keyof DeckJoins>, x: number, z: number, y?: number, stepM?: number): number {
  if (y !== undefined && bake.deckEdges.length > 0) {
    const deck = deckHeightAt(bake.roadGraph.nodes, bake.deckEdges, x, z, y, bake, stepM);
    if (deck !== null) return deck;
  }
  for (const b of bake.bridges) {
    if (Math.abs(x - b.x) <= b.lengthM * 0.5 && Math.abs(z - b.z) <= b.widthM * 0.5) return BRIDGE_DECK_TOP_M;
  }
  return 0;
}

/** Whether (x, z) is water: `surfaceAt` for the many places that only ask this, most of them nowhere near any. */
export function isWaterAt(bake: CityBake, x: number, z: number, drawbridgeOpenRatio: number): boolean {
  const { river } = bake;
  const near = (river && Math.abs(x - river.x) <= river.width * 0.5) || bake.water.covers(x, z);
  return Boolean(near) && surfaceAt(bake, x, z, drawbridgeOpenRatio) === 'water';
}

export function surfaceAt(bake: CityBake, x: number, z: number, drawbridgeOpenRatio: number, y?: number): SurfaceType {
  const { river, drawbridge } = bake;
  // Up on a road deck (a freeway over the river, say): road, whatever is below.
  if (y !== undefined && y > DECK_MIN_Y_M + 0.6 && bake.deckEdges.length > 0) {
    const deck = deckHeightAt(bake.roadGraph.nodes, bake.deckEdges, x, z, y, bake);
    if (deck !== null && deck > DECK_MIN_Y_M && y - deck < 2.5) return 'asphalt';
  }
  if (river && Math.abs(x - river.x) <= river.width * 0.5) {
    for (const b of bake.bridges) if (Math.abs(z - b.z) <= b.widthM * 0.5) return 'asphalt';
    if (drawbridge && Math.abs(z - drawbridge.z) <= drawbridge.width * 0.5 && !isDrawbridgeBlocking(drawbridgeOpenRatio)) {
      return 'asphalt';
    }
    return 'water';
  }
  // A path road runs over whatever ground it crosses.
  if (onPlainRoad(bake.roadGraph.nodes, bake.pathEdges, x, z)) return 'asphalt';
  for (const e of edgesNear(bake.roadGraph.nodes, bake.pathEdges, x, z)) if (coversPoint(bake.roadGraph.nodes, e, x, z)) return 'asphalt';
  // Water of any shape, except where a road crosses it on a bridge.
  if (bake.water.areas.length > 0 && bake.water.covers(x, z)) return onGroundRoad(bake, x, z) ? 'asphalt' : 'water';
  if (onSidewalk(bake, x, z) && !onGroundRoad(bake, x, z)) return 'sidewalk';
  for (const l of bake.lawns) if (inRect(l, x, z)) return 'grass';
  if (bake.grassPolys.areas.length > 0 && bake.grassPolys.covers(x, z) && !onGroundRoad(bake, x, z)) return 'grass';
  for (const r of bake.pavedRects) if (inRect(r, x, z)) return 'sidewalk';
  if (bake.pavedPolys.areas.length > 0 && bake.pavedPolys.covers(x, z) && !onGroundRoad(bake, x, z)) return 'sidewalk';
  return 'asphalt';
}

/**
 * Resolves the canonical `SurfaceMaterialID` (and optional zone friction overrides)
 * for cross-system physics, audio, and VFX routing.
 */
export function surfaceMaterialAt(
  bake: CityBake,
  x: number,
  z: number,
  drawbridgeOpenRatio: number,
  y?: number,
): { surfaceId: SurfaceMaterialID; frictionMul?: number; rollingResistance?: number } {
  const isElevatedDeck =
    y !== undefined &&
    y > DECK_MIN_Y_M + 0.6 &&
    bake.deckEdges.length > 0 &&
    deckHeightAt(bake.roadGraph.nodes, bake.deckEdges, x, z, y) !== null;
  if (!isElevatedDeck && bake.surfaceZones && bake.surfaceZones.length > 0) {
    const painted = resolvePaintedSurface(bake.surfaceZones, x, z);
    if (painted) return painted;
  }
  const base = surfaceAt(bake, x, z, drawbridgeOpenRatio, y);
  switch (base) {
    case 'water':
      return { surfaceId: 'water' };
    case 'grass':
      return { surfaceId: 'grass' };
    case 'sidewalk':
      return { surfaceId: 'concrete' };
    default:
      return { surfaceId: 'dry_asphalt' };
  }
}

/** Whether (x, z) is on the sidewalk beside a path street (a grid road crossing it wins). */
function onSidewalk(bake: CityBake, x: number, z: number): boolean {
  const nodes = bake.roadGraph.nodes;
  for (const e of edgesNear(nodes, bake.sidewalkEdges, x, z)) if (coversPoint(nodes, e, x, z)) return true;
  return false;
}

/** Whether (x, z) is on a road at street level (a grid road or a path). */
export function onGroundRoad(bake: CityBake, x: number, z: number): boolean {
  const nodes = bake.roadGraph.nodes;
  for (const e of edgesNear(nodes, bake.groundEdges, x, z)) if (coversPoint(nodes, e, x, z)) return true;
  return false;
}

/** How wide the sidewalk is either side of a street drawn as a path, metres. */
export const SIDEWALK_M = 4;

/** A bridge runs this far onto the bank at each end, so a car is on it before the water starts. */
const BRIDGE_LANDING_M = 4;

/** A bridge deck wherever a road on the ground runs over water of any shape. */
export function bakeWaterBridges(nodes: readonly CityRoadNode[], groundEdges: readonly CityRoadEdge[], water: AreaIndex): WaterBridge[] {
  const out: WaterBridge[] = [];
  if (water.areas.length === 0) return out;
  for (const e of groundEdges) {
    const A = nodes[e.a];
    const B = nodes[e.b];
    const len = Math.hypot(B.x - A.x, B.z - A.z);
    if (len < 1e-6) continue;
    const ux = (B.x - A.x) / len;
    const uz = (B.z - A.z) / len;
    for (const [t0, t1] of water.spansAlong(A.x, A.z, B.x, B.z)) {
      // Out onto the bank at each end, but not past the road's own junctions; through a
      // junction out on the water, far enough to overlap the bridges of the roads it meets.
      const s0 = Math.max(water.covers(A.x, A.z) ? -e.halfWidth : 0, t0 * len - BRIDGE_LANDING_M);
      const s1 = Math.min(water.covers(B.x, B.z) ? len + e.halfWidth : len, t1 * len + BRIDGE_LANDING_M);
      const sm = (s0 + s1) * 0.5;
      out.push({
        x: A.x + ux * sm,
        z: A.z + uz * sm,
        lengthM: s1 - s0,
        widthM: e.halfWidth * 2,
        yawRad: Math.atan2(-ux, -uz),
      });
    }
  }
  return out;
}

/**
 * Where a car that went into the water at (x, z) is put back: the bank road
 * beside the harbour river, or for water of any shape the nearest junction
 * on dry ground, facing along the road that leads away from the water.
 */
export function waterRespawn(bake: CityBake, x: number, z: number): RespawnPose {
  const { river } = bake;
  if (river && Math.abs(x - river.x) <= river.width * 0.5 + 2) return riverRespawn(river, x, z);
  const nodes = bake.roadGraph.nodes;
  let best: CityRoadNode | null = null;
  let bestD = Infinity;
  for (const n of nodes) {
    if (n.neighbors.length === 0 || (n.y ?? 0) > DECK_MIN_Y_M) continue;
    const d = Math.hypot(n.x - x, n.z - z);
    if (d >= bestD || bake.water.covers(n.x, n.z)) continue;
    best = n;
    bestD = d;
  }
  if (!best) return { x: 0, z: 0, yawRad: 0 };
  // Along the road that heads furthest from where the car went in.
  let yawRad = 0;
  let bestAway = -Infinity;
  for (const id of best.neighbors) {
    const m = nodes[id];
    const len = Math.hypot(m.x - best.x, m.z - best.z) || 1;
    const away = ((m.x - best.x) * (best.x - x) + (m.z - best.z) * (best.z - z)) / len;
    if (away > bestAway) {
      bestAway = away;
      yawRad = Math.atan2(-(m.x - best.x), -(m.z - best.z));
    }
  }
  return { x: best.x, z: best.z, yawRad };
}
