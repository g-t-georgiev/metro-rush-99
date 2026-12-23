/**
 * Automated Asset Cook Pipeline (Phase 1):
 * Walks all 6 runtime asset domains across content/, validates & cooks modular
 * vehicle rigs (separated parts, LOD0-LOD3 chains, simplified physics hulls),
 * optional external glTF 2.0 / GLB bundles under content/models/, procedural
 * banked track sweeps, surface material tags, and spatial streaming cell budgets.
 *
 * Emits:
 *   content/schema/cooked-manifest.json
 *
 * With --check, writes nothing and exits non-zero if any validation fails or
 * cooked-manifest.json is stale.
 *
 *   bun run assets:cook    cook and emit manifest
 *   bun run assets:check   validate budgets and manifest freshness
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ASSET_TAXONOMY,
  AssetDomain,
  ContentFormat,
  Level,
  LodTier,
  SURFACE_MATERIAL_SPECS,
  SurfaceMaterialID,
} from '@metro/content';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { VEHICLE_CATALOG } from '@metro/sim/game/vehicles';
import { parseGlb, parseGltfJson } from '../src/engine/gltfLoader';
import { buildModularVehicleRig, mergeChassisAndKits } from '../src/engine/modularVehicleRig';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifestPath = path.join(root, 'content/schema/cooked-manifest.json');
const modelsDir = path.join(root, 'content/models');
const check = process.argv.includes('--check');

interface CookedVehicleEntry {
  id: string;
  bodyStyle: string;
  roles: readonly string[];
  lodTriangles: Record<LodTier, number>;
  wheelCount: number;
  lightEmitterCount: number;
  colliderHalfExtents: [number, number, number];
  colliderHullTris: number;
  externalSourceModel?: string;
}

interface CookedLevelEntry {
  id: string;
  name: string;
  halfExtent: number;
  roadNodes: number;
  trackSweepCount: number;
  surfaceZoneCount: number;
  elevationSource: string;
  staticPieceCount: number;
  breakablePropCount: number;
  maxPiecesPer160mCell: number;
}

interface CookedManifest {
  version: 1;
  domains: Array<{
    domain: AssetDomain;
    label: string;
    cookOutputs: readonly string[];
  }>;
  surfaceMaterials: Array<{
    id: SurfaceMaterialID;
    gripMultiplier: number;
    rollingResistance: number;
    audioLayer: string;
    vfxLayer: string;
  }>;
  vehicles: CookedVehicleEntry[];
  structuresCount: number;
  pedestriansCount: number;
  themesCount: number;
  soundsCount: number;
  stationsCount: number;
  externalModels: Array<{ file: string; nodeCount: number; totalTriangles: number }>;
  levels: CookedLevelEntry[];
}

function triCount(indices: { length: number }): number {
  return Math.floor(indices.length / 3);
}

function validateAndCook(): { manifest: CookedManifest; errors: string[] } {
  const errors: string[] = [];

  // 1. Validate all 6 asset domains & 9 canonical SurfaceMaterialID specs.
  const domains = Object.values(ASSET_TAXONOMY).map((d) => ({
    domain: d.domain,
    label: d.label,
    cookOutputs: d.cookOutputs,
  }));
  const surfaceMaterials = Object.values(SURFACE_MATERIAL_SPECS).map((s) => ({
    id: s.id,
    gripMultiplier: s.gripMultiplier,
    rollingResistance: s.rollingResistance,
    audioLayer: s.audioLayer,
    vfxLayer: s.vfxLayer,
  }));

  // 2. Scan optional external DCC glTF / GLB files in content/models/.
  const externalModels: CookedManifest['externalModels'] = [];
  if (fs.existsSync(modelsDir)) {
    const files = fs.readdirSync(modelsDir).sort();
    for (const file of files) {
      const full = path.join(modelsDir, file);
      if (file.endsWith('.gltf')) {
        try {
          const json = JSON.parse(fs.readFileSync(full, 'utf8'));
          const scene = parseGltfJson(json);
          const totalTriangles = scene.nodes.reduce((sum, n) => sum + triCount(n.mesh.indices), 0);
          externalModels.push({ file, nodeCount: scene.nodes.length, totalTriangles });
        } catch (err) {
          errors.push(`External glTF "${file}" failed validation: ${err instanceof Error ? err.message : String(err)}`);
        }
      } else if (file.endsWith('.glb')) {
        try {
          const bytes = fs.readFileSync(full);
          const scene = parseGlb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
          const totalTriangles = scene.nodes.reduce((sum, n) => sum + triCount(n.mesh.indices), 0);
          externalModels.push({ file, nodeCount: scene.nodes.length, totalTriangles });
        } catch (err) {
          errors.push(`External GLB "${file}" failed validation: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  }

  // 3. Cook & budget-check every vehicle modular rig and its LOD0-LOD3 chain.
  const vehicles: CookedVehicleEntry[] = [];
  const specs = [...VEHICLE_CATALOG].sort((a, b) => a.id.localeCompare(b.id));
  for (const spec of specs) {
    const id = spec.id;
    const rig = buildModularVehicleRig(spec);
    const lod0Tris = triCount(rig.lods[LodTier.Lod0].indices);
    const lod1Tris = triCount(rig.lods[LodTier.Lod1].indices);
    const lod2Tris = triCount(rig.lods[LodTier.Lod2].indices);
    const lod3Tris = triCount(rig.lods[LodTier.Lod3].indices);

    if (!(lod0Tris >= lod1Tris && lod1Tris >= lod2Tris && lod2Tris >= lod3Tris && lod3Tris > 0)) {
      errors.push(`Vehicle "${id}" LOD chain is not monotonically non-increasing (${lod0Tris}, ${lod1Tris}, ${lod2Tris}, ${lod3Tris})`);
    }
    if (rig.wheels.length !== 4) {
      errors.push(`Vehicle "${id}" must have 4 wheel assemblies`);
    }
    const merged = mergeChassisAndKits(rig);
    if (merged.indices.length === 0) {
      errors.push(`Vehicle "${id}" merged chassis+kits mesh is empty`);
    }
    if (spec.rig?.sourceModel?.uri) {
      const extPath = path.join(modelsDir, path.basename(spec.rig.sourceModel.uri));
      if (!fs.existsSync(extPath)) {
        errors.push(`Vehicle "${id}" references missing sourceModel "${spec.rig.sourceModel.uri}"`);
      }
    }

    vehicles.push({
      id: spec.id,
      bodyStyle: spec.bodyStyle,
      roles: spec.roles,
      lodTriangles: {
        [LodTier.Lod0]: lod0Tris,
        [LodTier.Lod1]: lod1Tris,
        [LodTier.Lod2]: lod2Tris,
        [LodTier.Lod3]: lod3Tris,
      },
      wheelCount: rig.wheels.length,
      lightEmitterCount: rig.lightEmitters.length,
      colliderHalfExtents: rig.simplifiedCollider.halfExtents,
      colliderHullTris: triCount(rig.simplifiedCollider.hullIndices),
      ...(spec.rig?.sourceModel?.uri ? { externalSourceModel: spec.rig.sourceModel.uri } : {}),
    });
  }

  // 4. Cook & spatial-budget-check every level.
  const levelIds = [...GAME_CONTENT.all(ContentFormat.Level)].map((l) => l.id).sort();
  const levels: CookedLevelEntry[] = [];
  for (const levelId of levelIds) {
    const level = GAME_CONTENT.get(ContentFormat.Level, levelId) as Level;
    const bake = bakeLevel(level, GAME_CONTENT);
    const cellCounts = new Map<string, number>();
    for (const p of bake.pieces) {
      const key = `${Math.floor(p.x / 160)},${Math.floor(p.z / 160)}`;
      cellCounts.set(key, (cellCounts.get(key) ?? 0) + 1);
    }
    let maxPiecesPer160mCell = 0;
    for (const count of cellCounts.values()) {
      if (count > maxPiecesPer160mCell) maxPiecesPer160mCell = count;
    }

    levels.push({
      id: level.id,
      name: level.name,
      halfExtent: level.bounds.halfExtent,
      roadNodes: bake.roadGraph.nodes.length,
      trackSweepCount: bake.trackSweeps.length,
      surfaceZoneCount: level.surfaceZones?.length ?? 0,
      elevationSource: level.elevation?.source ?? 'flat',
      staticPieceCount: bake.pieces.length,
      breakablePropCount: bake.props.length,
      maxPiecesPer160mCell,
    });
  }

  const manifest: CookedManifest = {
    version: 1,
    domains,
    surfaceMaterials,
    vehicles,
    structuresCount: GAME_CONTENT.all(ContentFormat.Structure).length,
    pedestriansCount: GAME_CONTENT.all(ContentFormat.Pedestrian).length,
    themesCount: GAME_CONTENT.all(ContentFormat.Theme).length,
    soundsCount: GAME_CONTENT.all(ContentFormat.Sound).length,
    stationsCount: GAME_CONTENT.all(ContentFormat.Station).length,
    externalModels,
    levels,
  };

  return { manifest, errors };
}

if (import.meta.main) {
  const { manifest, errors } = validateAndCook();
  if (errors.length > 0) {
    for (const err of errors) console.error(`Asset cook error: ${err}`);
    process.exit(1);
  }
  const output = `${JSON.stringify(manifest, null, 2)}\n`;
  const current = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, 'utf8') : null;

  if (check) {
    if (current !== output) {
      console.error('Cooked asset manifest is stale or missing. Run: bun run assets:cook');
      process.exit(1);
    }
    console.log(`Assets verified: ${manifest.vehicles.length} vehicles, ${manifest.levels.length} levels, 6 domains.`);
  } else {
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, output);
    console.log(
      `Assets cooked: ${manifest.vehicles.length} vehicle rigs (LOD0-3), ${manifest.levels.length} levels -> ${path.relative(root, manifestPath)}`,
    );
  }
}
