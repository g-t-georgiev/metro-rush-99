import { describe, expect, test } from 'bun:test';
import {
  ASSET_TAXONOMY,
  AssetDomain,
  DCC_VEHICLE_NODE_NAMES,
  LOD_TRIANGLE_RATIOS,
  LodTier,
  ModularKitVariant,
  ModularPartSlot,
  SURFACE_MATERIAL_IDS,
  SURFACE_MATERIAL_SPECS,
  SurfaceMaterialID,
} from '@metro/content';
import { bakeLevel, surfaceMaterialAt } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { generateTrackSweep, resolvePaintedSurface, sampleElevationHeight } from '@metro/sim/game/trackSweep';
import { findVehicleSpec } from '@metro/sim/game/vehicles';
import {
  buildRigFromGltfScene,
  exportRigAsGltfJson,
  parseGlb,
  parseGltfJson,
  unpackGlb,
} from '../src/engine/gltfLoader';
import { generateLodChain, generateSimplifiedCollider } from '../src/engine/lodGenerator';
import { buildModularVehicleRig, mergeChassisAndKits } from '../src/engine/modularVehicleRig';
import { buildSweptRoadMeshes } from '../src/engine/trackSweepMesh';
import { addSurfaceZone, removeSurfaceZone, setPathField } from '../src/editor/pathEdits';
import { MIDTOWN_LEVEL } from './midtown';

describe('Phase 1: Runtime Asset Taxonomy & Surface Materials', () => {
  test('defines all 6 racing-game asset domains with external sources and cook outputs', () => {
    const domains = Object.values(AssetDomain);
    expect(domains).toHaveLength(6);
    for (const d of domains) {
      const desc = ASSET_TAXONOMY[d];
      expect(desc).toBeDefined();
      expect(desc.externalSources.length).toBeGreaterThan(0);
      expect(desc.cookOutputs.length).toBeGreaterThan(0);
    }
  });

  test('maps all 9 canonical SurfaceMaterialIDs to cross-system physics, audio, and VFX parameters', () => {
    expect(SURFACE_MATERIAL_IDS).toHaveLength(9);
    for (const id of SURFACE_MATERIAL_IDS) {
      const spec = SURFACE_MATERIAL_SPECS[id];
      expect(spec.id).toBe(id);
      expect(spec.gripMultiplier).toBeGreaterThan(0);
      expect(spec.rollingResistance).toBeGreaterThan(0);
      expect(spec.audioLayer.length).toBeGreaterThan(0);
      expect(spec.vfxLayer.length).toBeGreaterThan(0);
    }
    expect(SURFACE_MATERIAL_SPECS[SurfaceMaterialID.DryAsphalt].gripMultiplier).toBe(1.0);
    expect(SURFACE_MATERIAL_SPECS[SurfaceMaterialID.Sand].gripMultiplier).toBeLessThan(
      SURFACE_MATERIAL_SPECS[SurfaceMaterialID.DryAsphalt].gripMultiplier,
    );
    expect(SURFACE_MATERIAL_SPECS[SurfaceMaterialID.MetalGuardrail].vfxLayer).toBe('sparks');
  });

  test('exports standardized DCC node names and decreasing LOD ratios', () => {
    expect(DCC_VEHICLE_NODE_NAMES[ModularPartSlot.BrakeCaliper]).toContain('caliper_fl');
    expect(LOD_TRIANGLE_RATIOS[LodTier.Lod0]).toBe(1);
    expect(LOD_TRIANGLE_RATIOS[LodTier.Lod1]).toBeLessThan(LOD_TRIANGLE_RATIOS[LodTier.Lod0]);
    expect(LOD_TRIANGLE_RATIOS[LodTier.Lod2]).toBeLessThan(LOD_TRIANGLE_RATIOS[LodTier.Lod1]);
    expect(LOD_TRIANGLE_RATIOS[LodTier.Lod3]).toBeLessThan(LOD_TRIANGLE_RATIOS[LodTier.Lod2]);
  });
});

describe('Phase 1: Modular Vehicle Rigs, Kit Swaps, LOD0-LOD3 & Colliders', () => {
  test('separates chassis, cockpit, 4 wheel assemblies, brake rotors/calipers, and suspension arms', () => {
    const spec = findVehicleSpec('kestrel_gt')!;
    const rig = buildModularVehicleRig(spec);

    expect(rig.chassisBody.positions.length).toBeGreaterThan(0);
    expect(rig.interiorCockpit.positions.length).toBeGreaterThan(0);
    expect(rig.wheels).toHaveLength(4);
    for (const w of rig.wheels) {
      expect(w.tireAndRim.positions.length).toBeGreaterThan(0);
      expect(w.brakeRotor.positions.length).toBeGreaterThan(0);
      expect(w.brakeCaliper.positions.length).toBeGreaterThan(0);
      expect(w.suspensionArm.positions.length).toBeGreaterThan(0);
    }
    expect(rig.lightEmitters.length).toBeGreaterThanOrEqual(4);

    // Kit overrides swap bumper/spoiler/hood variants cleanly without zeroing vertex counts.
    const aeroRig = buildModularVehicleRig(spec, {
      kitOverrides: {
        frontBumper: ModularKitVariant.Aero,
        rearBumper: ModularKitVariant.Carbon,
        spoiler: ModularKitVariant.Aero,
        hood: ModularKitVariant.Rally,
      },
    });
    expect(aeroRig.swappableParts.spoiler.variant).toBe(ModularKitVariant.Aero);
    expect(aeroRig.swappableParts.hood.variant).toBe(ModularKitVariant.Rally);
    expect(mergeChassisAndKits(aeroRig).positions.length).toBeGreaterThan(rig.chassisBody.positions.length);
  });

  test('generates monotonically decreasing LOD0-LOD3 meshes and simplified collision hull', () => {
    const rig = buildModularVehicleRig(findVehicleSpec('kestrel_gt')!);
    const t0 = rig.lods[LodTier.Lod0].indices.length / 3;
    const t1 = rig.lods[LodTier.Lod1].indices.length / 3;
    const t2 = rig.lods[LodTier.Lod2].indices.length / 3;
    const t3 = rig.lods[LodTier.Lod3].indices.length / 3;
    expect(t0).toBeGreaterThanOrEqual(t1);
    expect(t1).toBeGreaterThanOrEqual(t2);
    expect(t2).toBeGreaterThanOrEqual(t3);
    expect(t3).toBeGreaterThan(0);

    const chain = generateLodChain(rig.chassisBody);
    expect(chain[LodTier.Lod0]).toBe(rig.chassisBody);

    const hull = generateSimplifiedCollider(rig.chassisBody);
    expect(hull.hullIndices.length / 3).toBe(12);
    expect(hull.halfExtents[0]).toBeGreaterThan(0.5);
    expect(hull.halfExtents[1]).toBeGreaterThan(0.3);
    expect(hull.halfExtents[2]).toBeGreaterThan(1.0);
  });
});

describe('Phase 1: glTF 2.0 & GLB Modular Asset Importer Round-Trip', () => {
  test('round-trips a ModularVehicleRig through glTF 2.0 JSON and binary GLB containers', () => {
    const spec = findVehicleSpec('kestrel_gt')!;
    const rig = buildModularVehicleRig(spec);
    const gltfDoc = exportRigAsGltfJson(rig);
    const parsed = parseGltfJson(gltfDoc);
    expect(parsed.nodes.length).toBeGreaterThanOrEqual(6);

    const rebuilt = buildRigFromGltfScene(spec.id, spec.bodyStyle, parsed, rig);
    expect(rebuilt.vehicleId).toBe(rig.vehicleId);
    expect(rebuilt.chassisBody.positions.length).toBeGreaterThan(0);
    expect(rebuilt.swappableParts.spoiler.mesh.positions.length).toBeGreaterThan(0);

    // Pack into a valid binary GLB (magic 0x46546C67, version 2, JSON + BIN chunks) and decode it back.
    const gltfNoUri = structuredClone(gltfDoc);
    const b64 = gltfNoUri.buffers![0].uri!.split(',')[1];
    const binRaw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    delete gltfNoUri.buffers![0].uri;

    const jsonStr = JSON.stringify(gltfNoUri);
    const jsonBytesRaw = new TextEncoder().encode(jsonStr);
    const jsonPad = (4 - (jsonBytesRaw.length % 4)) % 4;
    const jsonChunkLen = jsonBytesRaw.length + jsonPad;
    const binPad = (4 - (binRaw.length % 4)) % 4;
    const binChunkLen = binRaw.length + binPad;
    const totalLen = 12 + 8 + jsonChunkLen + 8 + binChunkLen;

    const glb = new Uint8Array(totalLen);
    const dv = new DataView(glb.buffer);
    dv.setUint32(0, 0x46546c67, true); // glTF
    dv.setUint32(4, 2, true);
    dv.setUint32(8, totalLen, true);
    dv.setUint32(12, jsonChunkLen, true);
    dv.setUint32(16, 0x4e4f534a, true); // JSON
    glb.set(jsonBytesRaw, 20);
    for (let i = 0; i < jsonPad; i++) glb[20 + jsonBytesRaw.length + i] = 0x20;
    const binHdr = 20 + jsonChunkLen;
    dv.setUint32(binHdr, binChunkLen, true);
    dv.setUint32(binHdr + 4, 0x004e4942, true); // BIN
    glb.set(binRaw, binHdr + 8);

    const unpacked = unpackGlb(glb.buffer);
    expect(unpacked.binChunk).not.toBeNull();
    const glbScene = parseGlb(glb.buffer);
    expect(glbScene.nodes.length).toBe(parsed.nodes.length);
  });
});

describe('Phase 1: Houdini-Style Banked Road Sweeps, DEM/LiDAR Elevation & Surface Zones', () => {
  test('sweeps banked & cambered splines with kerbs, guardrails, terrain skirts, and scattered props', () => {
    const elevation = {
      source: 'dem-grid' as const,
      cellSizeM: 100,
      cols: 3,
      rows: 3,
      heightsM: [0, 2, 4, 0, 3, 6, 0, 2, 4],
    };
    const hCenter = sampleElevationHeight(elevation, 0, 0, 100);
    expect(hCenter).toBeCloseTo(3, 4);

    const sweep = generateTrackSweep(
      {
        points: [
          [-80, 0],
          [0, 0],
          [80, 80],
        ],
        widthM: 18,
        curveRadiusM: 25,
        bankDeg: 14,
        camberDeg: 2,
        surfaceId: SurfaceMaterialID.WetTarmac,
        kerbs: 'both',
        guardrails: 'outer',
        terrainSkirt: true,
        scatter: { prefab: 'pole', spacingM: 20 },
      },
      elevation,
      100,
    );

    expect(sweep.sections.length).toBeGreaterThan(4);
    expect(sweep.sections.some((s) => Math.abs(s.bankRad) > 0.15)).toBe(true);
    expect(sweep.kerbSegments.length).toBeGreaterThan(0);
    expect(sweep.guardrailSegments.length).toBeGreaterThan(0);
    expect(sweep.terrainSkirtSegments.length).toBeGreaterThan(0);
    expect(sweep.scatteredProps.length).toBeGreaterThan(2);

    const meshes = buildSweptRoadMeshes(sweep);
    expect(meshes.roadSurface.positions.length).toBeGreaterThan(0);
    expect(meshes.kerbs?.positions.length).toBeGreaterThan(0);
    expect(meshes.guardrails?.positions.length).toBeGreaterThan(0);
    expect(meshes.terrainSkirts?.positions.length).toBeGreaterThan(0);
  });

  test('resolves painted surfaceZones in CityBake and editor pathEdits helpers', () => {
    const zones = [
      { id: 'gravel-trap', surfaceId: SurfaceMaterialID.Gravel, frictionMul: 0.62, rect: [40, 40, 80, 80] as [number, number, number, number] },
    ];
    expect(resolvePaintedSurface(zones, 60, 60)?.surfaceId).toBe(SurfaceMaterialID.Gravel);
    expect(resolvePaintedSurface(zones, 0, 0)).toBeNull();

    const customLevel = structuredClone(MIDTOWN_LEVEL);
    customLevel.surfaceZones = zones;
    customLevel.roads.paths.push({
      id: 'banked-sweep',
      points: [
        [-120, -120],
        [0, -120],
      ],
      widthM: 20,
      curveRadiusM: 0,
      kind: 'street',
      bankDeg: 10,
      kerbs: 'both',
      guardrails: 'outer',
    });

    const bake = bakeLevel(customLevel, GAME_CONTENT);
    expect(bake.trackSweeps).toHaveLength(1);
    expect(surfaceMaterialAt(bake, 60, 60, 0).surfaceId).toBe(SurfaceMaterialID.Gravel);

    const r1 = setPathField(structuredClone(customLevel), 0, 'bankDeg', 8);
    expect(r1.ok).toBe(true);
    const r2 = addSurfaceZone(structuredClone(MIDTOWN_LEVEL), zones[0]);
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.doc.surfaceZones).toHaveLength(1);
      const r3 = removeSurfaceZone(r2.doc, 0);
      expect(r3.ok).toBe(true);
      if (r3.ok) expect(r3.doc.surfaceZones).toBeUndefined();
    }
  });
});
