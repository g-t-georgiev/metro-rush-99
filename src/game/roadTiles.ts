import { slabHeightAt } from '@metro/sim/engine/slabSurface';
import type { Steps } from '@metro/sim/engine/steps';
import { type CityBake, looksOf, SIDEWALK_M } from '@metro/sim/game/cityBake';
import { ribbonJoinedAt } from '@metro/sim/game/deckRibbon';
import { DECK_THICKNESS_M } from '@metro/sim/game/deckWalls';
import { type ElevatedEdgeExit, exitHeightAt, sideReachM } from '@metro/sim/game/edgeExits';
import { PILLAR_HALF_M, RAIL_VIS_W, railGoesOn } from '@metro/sim/game/roadDecks';
import { createRibbonDeckMeshes } from '../engine/deckMesh';
import {
  createBoxMesh,
  createCylinderMesh,
  createDeckMeshes,
  createFacetMesh,
  createJunctionPadMesh,
  createPlaneMesh,
  createSlopedWallMesh,
  type MeshData,
  type PlacedMesh,
} from '../engine/mesh';
import { capFacets, type CapStrip } from './roadCaps';
import { OUTSKIRTS_M } from './worldStreamingRuntime';

/** Crash barriers along raised roads. */
const DECK_RAIL_HEIGHT_M = 1.05;
/** A bridge over water of any shape: its slab, and its road just above the roads that lead onto it. */
const WATER_BRIDGE_THICKNESS_M = 0.8;
const WATER_BRIDGE_Y = 0.055;
/** Road pieces are merged into one mesh per tile this size (drawn and culled together). */
const ROAD_TILE_M = 160;
/** Roads at any angle lie over sidewalks and lawns (0.035 and 0.03), with clear layer separation by road class. */
const PATH_ROAD_Y = 0.042;
/** A low raised road that came down outside the city lies this much over the other ways out, which it may cross. */
const LOW_WAY_OUT_ABOVE_M = 0.02;
/** The bare road inside a junction lies this much under the lined road, still over the round caps. */
const BARE_BELOW_M = 0.0012;
/** Sidewalks beside path streets: over parks and plazas (0.006, 0.011), under water (0.016) and the road. */
const SIDEWALK_Y = 0.014;
const SIDEWALK_TILE_M = 6;

/** All roads of a square of the map, by what they are paved with; drawn and culled together. */
export interface RoadTile {
  /** Its middle. */
  x: number;
  z: number;
  road: PlacedMesh[];
  roadPlain: PlacedMesh[];
  roadOneWay: PlacedMesh[];
  concrete: PlacedMesh[];
  walk: PlacedMesh[];
}

/** The shapes of every road, sidewalk and raised road of a city, tile by tile, with places to take a break. */
export function* roadTileSteps(bake: CityBake): Steps<RoadTile[]> {
  const at = (part: 'roadworks', done: number) => ({ part, done });
  const looks = looksOf(bake);
  // Roads at any angle and raised roads, merged into one mesh per tile and texture (a
  // city has hundreds of stretches): ground strips with round caps at the joins, then
  // deck slabs with crash barriers, round pads over raised joins, and pillars.
  const tiles = new Map<string, RoadTile>();
  const tileOf = (x: number, z: number) => {
    const tx = Math.floor(x / ROAD_TILE_M);
    const tz = Math.floor(z / ROAD_TILE_M);
    const key = `${tx},${tz}`;
    let t = tiles.get(key);
    if (!t) tiles.set(key, (t = { x: (tx + 0.5) * ROAD_TILE_M, z: (tz + 0.5) * ROAD_TILE_M, road: [], roadPlain: [], roadOneWay: [], concrete: [], walk: [] }));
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
  const boundaryStubNodes = new Set<number>();
  for (const s of bake.groundBoundaryStubs) boundaryStubNodes.add(s.node);
  for (const s of bake.elevatedEdgeExits) boundaryStubNodes.add(s.node);

  /** Dead ends at the map edge whose road is one-way: the bit drawn on past them is marked the same. */
  const oneWayEnds = new Set<number>();
  for (const e of bake.roadGraph.edges ?? []) if (e.oneWay) for (const id of [e.a, e.b]) if (boundaryStubNodes.has(id)) oneWayEnds.add(id);
  for (const x of bake.edgeExits) if (bake.pathEdges.some((e) => e.oneWay && (e.a === x.node || e.b === x.node))) oneWayEnds.add(x.node);

  /** The strips drawn from each junction or bend, for the round cap between them. */
  const strips = new Map<number, typeof bake.pathEdges>();
  for (let ei = 0; ei < bake.pathEdges.length; ei++) {
    if (ei % 8 === 0) yield at('roadworks', (ei / bake.pathEdges.length) * 0.15);
    const e = bake.pathEdges[ei];
    const A = roadNodes[e.a];
    const B = roadNodes[e.b];
    const dx = B.x - A.x;
    const dz = B.z - A.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) continue;
    // Micro-layer road classes & crossings so overlapping quads never Z-fight.
    const roadY = e.freeway
      ? PATH_ROAD_Y + 0.006 + (ei % 4) * 0.00035
      : e.local
        ? PATH_ROAD_Y - 0.006 + (ei % 6) * 0.00035
        : PATH_ROAD_Y + (ei % 8) * 0.00045;
    const roadTile = tileOf((A.x + B.x) * 0.5, (A.z + B.z) * 0.5);
    /** The road from `from` to `to` metres along, in one of the textures. */
    const pave = (bucket: PlacedMesh[], from: number, to: number, y: number): void => {
      const [long, at] = [to - from, (from + to) / 2 / len];
      if (long < 0.05) return;
      bucket.push({ mesh: createPlaneMesh(e.halfWidth * 2, long, 1, Math.max(1, Math.round(long / 20)), [1, 1, 1]), x: A.x + dx * at, y, z: A.z + dz * at, yaw: Math.atan2(dx, dz) });
    };
    // Lines end where a junction begins: it is bare inside.
    const [bareA, bareB] = looks.bareEnds.get(e) ?? [0, 0];
    if (e.local || len - bareA - bareB < 8) pave(roadTile.roadPlain, 0, len, roadY - (e.local ? 0 : BARE_BELOW_M));
    else {
      pave(e.oneWay ? roadTile.roadOneWay : roadTile.road, bareA, len - bareB, roadY);
      pave(roadTile.roadPlain, 0, bareA, roadY - BARE_BELOW_M);
      pave(roadTile.roadPlain, len - bareB, len, roadY - BARE_BELOW_M);
    }
    for (const n of [A, B]) {
      if (boundaryStubNodes.has(n.id)) continue;
      strips.set(n.id, [...(strips.get(n.id) ?? []), e]);
    }
  }
  let capsDone = 0;
  for (const [id, joined] of strips) {
    if (capsDone++ % 200 === 0) yield at('roadworks', 0.15);
    const { x, z } = roadNodes[id];
    const radius = Math.max(...joined.map((e) => e.halfWidth));
    // A bend is drawn in short pieces: a wide cap also reaches those after the next one.
    const near = new Set(joined);
    for (const e of near) for (const n of [e.a, e.b]) if (Math.hypot(roadNodes[n].x - x, roadNodes[n].z - z) < radius * 2) for (const next of strips.get(n) ?? []) near.add(next);
    const around = [...near].map((e): CapStrip => {
      const [A, B] = [roadNodes[e.a], roadNodes[e.b]];
      const length = Math.hypot(B.x - A.x, B.z - A.z);
      return { x: A.x - x, z: A.z - z, ux: (B.x - A.x) / length, uz: (B.z - A.z) / length, halfWidth: e.halfWidth, length };
    });
    const facets = capFacets(radius, around).map((f) => f.map(([fx, fz]) => ({ x: fx, y: 0, z: fz })));
    if (facets.length > 0) tileOf(x, z).roadPlain.push({ mesh: createFacetMesh(facets, { x: 0, z: 0 }), x, y: joined.every((e) => e.local) ? 0.035 : 0.0405, z });
  }
  // Sidewalks along the streets drawn as paths (one mesh per tile, like the roads).
  const kerbed = new Set<string>();
  for (let si = 0; si < bake.sidewalkEdges.length; si++) {
    if (si % 8 === 0) yield at('roadworks', 0.15 + (si / bake.sidewalkEdges.length) * 0.1);
    const e = bake.sidewalkEdges[si];
    const A = roadNodes[e.a];
    const B = roadNodes[e.b];
    const dx = B.x - A.x;
    const dz = B.z - A.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) continue;
    const w = e.halfWidth * 2;
    const walkY = SIDEWALK_Y + (si % 4) * 0.0003;
    const strip = createPlaneMesh(w, len, Math.max(1, Math.round(w / SIDEWALK_TILE_M)), Math.max(1, Math.round(len / SIDEWALK_TILE_M)), [1, 1, 1]);
    tileOf((A.x + B.x) * 0.5, (A.z + B.z) * 0.5).walk.push({ mesh: strip, x: (A.x + B.x) * 0.5, y: walkY, z: (A.z + B.z) * 0.5, yaw: Math.atan2(dx, dz) });
    for (const n of [A, B]) {
      if (boundaryStubNodes.has(n.id)) continue;
      const key = `${n.id}:${e.halfWidth}`;
      if (kerbed.has(key)) continue;
      kerbed.add(key);
      tileOf(n.x, n.z).walk.push({ mesh: capMesh(e.halfWidth, 0.01), x: n.x, y: SIDEWALK_Y - 0.003, z: n.z });
    }
  }
  const deckAt = new Map<number, Array<CityBake['deckEdges'][number]>>();
  for (const e of bake.deckEdges) for (const id of [e.a, e.b]) deckAt.set(id, [...(deckAt.get(id) ?? []), e]);
  const joinedDeck = (e: CityBake['deckEdges'][number], id: number): boolean => {
    const ribbon = looks.deckRibbons.get(e);
    return ribbon !== undefined && ribbonJoinedAt(ribbon, id);
  };
  const runWidth = new Map<number, number>();
  for (const { run, edge } of looks.deckRibbons.values()) runWidth.set(run, Math.max(runWidth.get(run) ?? 0, edge.halfWidth));
  for (let di = 0; di < bake.deckEdges.length; di++) {
    if (di % 8 === 0) yield at('roadworks', 0.25 + (di / bake.deckEdges.length) * 0.2);
    const e = bake.deckEdges[di];
    const ribbon = looks.deckRibbons.get(e);
    if (!ribbon) continue;
    const mx = (roadNodes[e.a].x + roadNodes[e.b].x) * 0.5;
    const mz = (roadNodes[e.a].z + roadNodes[e.b].z) * 0.5;
    const { top, body } = createRibbonDeckMeshes(ribbon, looks.deckSideRails.get(e) ?? [], mx, mz, {
      thicknessM: DECK_THICKNESS_M,
      railHeightM: DECK_RAIL_HEIGHT_M,
      railWidthM: RAIL_VIS_W,
      railGoesOn: (side, end) => railGoesOn(roadNodes, bake.deckEdges, looks.deckSideRails, ribbon, side, end),
    });
    // Separate highway/ramp tiers cleanly so overlapping/merging decks never Z-fight at distance; one height for a whole run.
    const widest = runWidth.get(ribbon.run) ?? e.halfWidth;
    const y = (widest >= 9 ? 0.042 : widest >= 6 ? 0.026 : 0.012) + (ribbon.run % 5) * 0.0018;
    const tile = tileOf(mx, mz);
    (e.oneWay ? tile.roadOneWay : tile.road).push({ mesh: top, x: mx, y, z: mz });
    tile.concrete.push({ mesh: body, x: mx, y, z: mz });
  }
  yield at('roadworks', 0.45);
  for (const [id, outline] of bake.deckPads) {
    // Where one road runs on into the next there is nothing between them to draw.
    if (boundaryStubNodes.has(id) || deckAt.get(id)?.some((e) => joinedDeck(e, id))) continue;
    const n = roadNodes[id];
    const y = n.y ?? 0;
    // Recessed cleanly beneath the decks it joins.
    const { top, body } = createJunctionPadMesh(outline, DECK_THICKNESS_M, (x, z) => slabHeightAt(bake.deckSlabs.get(id)!, n.x + x, n.z + z) - y);
    const tile = tileOf(n.x, n.z);
    tile.roadPlain.push({ mesh: top, x: n.x, y: y + 0.008, z: n.z });
    tile.concrete.push({ mesh: body, x: n.x, y: y + 0.006, z: n.z });
  }
  yield at('roadworks', 0.47);
  // The wedges beside roads that part, a hair over the road they lie on.
  for (const w of bake.deckWedges) {
    const { x, z } = w.collider.center;
    tileOf(x, z).roadPlain.push({ mesh: createFacetMesh([w.corners], { x, z }), x, y: 0.045, z });
  }
  yield at('roadworks', 0.475);
  for (const w of looks.deckWalls) {
    // Drawn up to just inside the slab, whose own side shows above that.
    const [y0, y1] = [w.y0, w.y1].map((y) => Math.max(0, y - DECK_THICKNESS_M + 0.1));
    if (y0 === 0 && y1 === 0) continue;
    // Its -x end, as seen from in front: the left one.
    const [left, right] = (w.to.x - w.from.x) * w.outZ - (w.to.z - w.from.z) * w.outX > 0 ? [y0, y1] : [y1, y0];
    const mesh = createSlopedWallMesh(Math.hypot(w.to.x - w.from.x, w.to.z - w.from.z), left, right);
    const [x, z] = [(w.from.x + w.to.x) * 0.5, (w.from.z + w.to.z) * 0.5];
    tileOf(x, z).concrete.push({ mesh, x, y: 0, z, yaw: Math.atan2(w.outX, w.outZ) });
  }
  yield at('roadworks', 0.48);
  for (const r of looks.deckPadRails) {
    const rail = createBoxMesh(r.width, r.visHeight, r.visDepth, [1, 1, 1], Math.max(1, Math.round(r.width / 4)));
    tileOf(r.x, r.z).concrete.push({ mesh: rail, x: r.x, y: r.y + r.visHeight * 0.5, z: r.z, yaw: r.yaw });
  }
  yield at('roadworks', 0.485);
  // Bridges over water of any shape: a flat deck with barriers, the road's own surface on top.
  for (const b of bake.waterBridges) {
    const { top, body } = createDeckMeshes(b.lengthM, b.widthM * 0.5, 0, WATER_BRIDGE_THICKNESS_M, DECK_RAIL_HEIGHT_M);
    const tile = tileOf(b.x, b.z);
    // The deck meshes run along local +z; the bridge's yaw is a ramp collider's (facing -z), the same line.
    tile.road.push({ mesh: top, x: b.x, y: WATER_BRIDGE_Y, z: b.z, yaw: b.yawRad });
    tile.concrete.push({ mesh: body, x: b.x, y: WATER_BRIDGE_Y, z: b.z, yaw: b.yawRad });
  }
  for (const p of looks.deckPillars) {
    const pillar = createBoxMesh(PILLAR_HALF_M * 2, p.top, PILLAR_HALF_M * 2, [1, 1, 1], Math.max(1, Math.round(p.top / 4)));
    tileOf(p.x, p.z).concrete.push({ mesh: pillar, x: p.x, y: p.top * 0.5, z: p.z });
  }
  // Close every clamped interior border stub up to the map wall so no road ends 12 m short of the border.
  for (let si = 0; si < bake.groundBoundaryStubs.length; si++) {
    const s = bake.groundBoundaryStubs[si];
    const gapLen = Math.hypot(s.edgeX - s.x, s.edgeZ - s.z);
    if (gapLen < 0.25) continue;
    const mx = (s.x + s.edgeX) * 0.5;
    const mz = (s.z + s.edgeZ) * 0.5;
    const yaw = Math.atan2(s.dirX, s.dirZ);
    const roadY = s.freeway ? PATH_ROAD_Y + 0.005 : PATH_ROAD_Y - 0.001;
    const stubTile = tileOf(mx, mz);
    (oneWayEnds.has(s.node) ? stubTile.roadOneWay : stubTile.road).push({
      mesh: createPlaneMesh(s.halfWidth * 2, gapLen + 0.4, 1, Math.max(1, Math.round(gapLen / 12)), [1, 1, 1]),
      x: mx,
      y: roadY,
      z: mz,
      yaw,
    });
    if (!s.freeway) {
      const w = (s.halfWidth + SIDEWALK_M) * 2;
      tileOf(mx, mz).walk.push({
        mesh: createPlaneMesh(w, gapLen + 0.4, Math.max(1, Math.round(w / SIDEWALK_TILE_M)), Math.max(1, Math.round(gapLen / SIDEWALK_TILE_M)), [1, 1, 1]),
        x: mx,
        y: SIDEWALK_Y - 0.0005,
        z: mz,
        yaw,
      });
    }
  }
  yield at('roadworks', 0.49);
  /** A low one comes down to the ground past the edge, walled in below, and goes on there as a road like any other. */
  const lowWayOut = (ex: ElevatedEdgeExit, lengthM: number, tierOffset: number, yaw: number): void => {
    const footY = PATH_ROAD_Y + LOW_WAY_OUT_ABOVE_M;
    const downM = ex.y / ex.down;
    const at = (outM: number) => ({ x: ex.edgeX + ex.dirX * outM, z: ex.edgeZ + ex.dirZ * outM });
    const paved = (p: { x: number; z: number }) => (oneWayEnds.has(ex.node) ? tileOf(p.x, p.z).roadOneWay : tileOf(p.x, p.z).road);
    const topY = ex.y + tierOffset;
    const mid = at(downM / 2);
    const { top, body } = createDeckMeshes(downM, ex.halfWidth, footY - topY, DECK_THICKNESS_M, DECK_RAIL_HEIGHT_M);
    paved(mid).push({ mesh: top, ...mid, y: (topY + footY) / 2, yaw });
    tileOf(mid.x, mid.z).concrete.push({ mesh: body, ...mid, y: (topY + footY) / 2, yaw });
    const flatM = lengthM - downM;
    const flat = at(downM + flatM / 2);
    paved(flat).push({ mesh: createPlaneMesh(ex.halfWidth * 2, flatM, 1, Math.max(1, Math.round(flatM / 20)), [1, 1, 1]), ...flat, y: footY, yaw });
    for (const side of [-1, 1] as const) {
      // Up to the map edge the city's own walls stand there.
      const fromM = sideReachM(ex, side);
      if (fromM >= downM) continue;
      const wallY = (outM: number) => Math.max(0, exitHeightAt(ex, outM) - DECK_THICKNESS_M + 0.1);
      const p = at((fromM + downM) / 2);
      // Seen from in front its left end is the far one on the left side of the road, and the near one on the right side.
      const [left, right] = side < 0 ? [wallY(downM), wallY(fromM)] : [wallY(fromM), wallY(downM)];
      if (left === 0 && right === 0) continue;
      const [outX, outZ] = [-ex.dirZ * side, ex.dirX * side];
      tileOf(p.x, p.z).concrete.push({ mesh: createSlopedWallMesh(downM - fromM, left, right), x: p.x + outX * ex.halfWidth, y: 0, z: p.z + outZ * ex.halfWidth, yaw: Math.atan2(outX, outZ) });
    }
  };
  // Elevated highways clipped near the border continue smoothly to a border viaduct barrier and out toward the horizon.
  for (const ex of bake.elevatedEdgeExits) {
    const gapLen = Math.hypot(ex.edgeX - ex.x, ex.edgeZ - ex.z);
    const yaw = Math.atan2(ex.dirX, ex.dirZ);
    const tierOffset = ex.halfWidth >= 9 ? 0.016 : ex.halfWidth >= 6 ? 0.012 : 0.008;
    if (gapLen >= 0.25) {
      const mx = (ex.x + ex.edgeX) * 0.5;
      const mz = (ex.z + ex.edgeZ) * 0.5;
      const { top, body } = createDeckMeshes(gapLen + 0.4, ex.halfWidth, 0, DECK_THICKNESS_M, DECK_RAIL_HEIGHT_M);
      const tile = tileOf(mx, mz);
      (oneWayEnds.has(ex.node) ? tile.roadOneWay : tile.road).push({ mesh: top, x: mx, y: ex.y + tierOffset, z: mz, yaw });
      tile.concrete.push({ mesh: body, x: mx, y: ex.y + tierOffset, z: mz, yaw });
    }
    const extLen = Math.min(OUTSKIRTS_M, 200);
    if (ex.down > 0) {
      lowWayOut(ex, extLen, tierOffset, yaw);
      continue;
    }
    const ox = ex.edgeX + ex.dirX * (extLen * 0.5);
    const oz = ex.edgeZ + ex.dirZ * (extLen * 0.5);
    const { top: outTop, body: outBody } = createDeckMeshes(extLen, ex.halfWidth, 0, DECK_THICKNESS_M, DECK_RAIL_HEIGHT_M);
    const outTile = tileOf(ox, oz);
    (oneWayEnds.has(ex.node) ? outTile.roadOneWay : outTile.road).push({ mesh: outTop, x: ox, y: ex.y + tierOffset, z: oz, yaw });
    outTile.concrete.push({ mesh: outBody, x: ox, y: ex.y + tierOffset, z: oz, yaw });
  }
  // The roads out of town run on from the wall gap into the fog (deduped near close exits).
  const drawnExits: Array<{ side: string; at: number }> = [];
  for (let xi = 0; xi < bake.edgeExits.length; xi++) {
    const x = bake.edgeExits[xi];
    const at = x.side === 'north' || x.side === 'south' ? x.edgeX : x.edgeZ;
    if (drawnExits.some((d) => d.side === x.side && Math.abs(d.at - at) < 16)) continue;
    drawnExits.push({ side: x.side, at });
    const len = OUTSKIRTS_M;
    const steps = Math.ceil(len / ROAD_TILE_M);
    const exitY = PATH_ROAD_Y - 0.001 + (xi % 3) * 0.0003;
    // Start outside the interior node (from edgeX/edgeZ outward) so it never overlaps town streets.
    for (let i = 0; i < steps; i++) {
      const s0 = (i * len) / steps;
      const s1 = ((i + 1) * len) / steps;
      const mx = x.edgeX + x.dirX * (s0 + s1) * 0.5;
      const mz = x.edgeZ + x.dirZ * (s0 + s1) * 0.5;
      const strip = createPlaneMesh(x.halfWidth * 2, s1 - s0, 1, Math.max(1, Math.round((s1 - s0) / 20)), [1, 1, 1]);
      const outTile = tileOf(mx, mz);
      (oneWayEnds.has(x.node) ? outTile.roadOneWay : outTile.road).push({ mesh: strip, x: mx, y: exitY, z: mz, yaw: Math.atan2(x.dirX, x.dirZ) });
    }
  }
  return [...tiles.values()];
}
