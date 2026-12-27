import { Level, SurfaceMaterialID } from '@metro/content';
import { Vec3 } from '../engine/math';
import { expandPath, RoadPathPoint } from './roadNetwork';

export type ElevationGrid = NonNullable<Level['elevation']>;
export type SurfaceZoneSpec = NonNullable<Level['surfaceZones']>[number];

export interface RoadSweepOptions {
  points: ReadonlyArray<RoadPathPoint>;
  widthM: number;
  curveRadiusM?: number;
  bankDeg?: number;
  camberDeg?: number;
  surfaceId?: SurfaceMaterialID;
  kerbs?: 'none' | 'inner' | 'both';
  guardrails?: 'none' | 'outer' | 'both';
  terrainSkirt?: boolean;
  scatter?: { prefab: string; spacingM: number };
}

export interface SweepCrossSection {
  center: Vec3;
  leftEdge: Vec3;
  rightEdge: Vec3;
  crownCenter: Vec3;
  normal: Vec3;
  rightDir: Vec3;
  arcDistM: number;
  bankRad: number;
}

export interface SweepStripSegment {
  aLeft: Vec3;
  aRight: Vec3;
  bLeft: Vec3;
  bRight: Vec3;
  normal: Vec3;
  surfaceId: SurfaceMaterialID;
}

export interface SweepScatteredProp {
  prefab: string;
  x: number;
  y: number;
  z: number;
  yawRad: number;
}

export interface TrackSweepResult {
  surfaceId: SurfaceMaterialID;
  sections: SweepCrossSection[];
  kerbSegments: SweepStripSegment[];
  guardrailSegments: SweepStripSegment[];
  terrainSkirtSegments: SweepStripSegment[];
  scatteredProps: SweepScatteredProp[];
  totalLengthM: number;
}

/** Bilinearly samples a LiDAR/DEM elevation heightfield at world `(x, z)` (0 when flat/absent). */
export function sampleElevationHeight(
  elevation: ElevationGrid | undefined,
  x: number,
  z: number,
  halfExtent: number,
): number {
  if (!elevation || elevation.source === 'flat' || elevation.heightsM.length === 0) return 0;
  const cols = Math.max(2, elevation.cols);
  const rows = Math.max(2, elevation.rows);
  const cell = Math.max(1, elevation.cellSizeM);
  const fx = Math.max(0, Math.min(cols - 1.0001, (x + halfExtent) / cell));
  const fz = Math.max(0, Math.min(rows - 1.0001, (z + halfExtent) / cell));
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  const at = (r: number, c: number) => elevation.heightsM[Math.min(elevation.heightsM.length - 1, r * cols + c)] ?? 0;
  const h00 = at(iz, ix);
  const h10 = at(iz, ix + 1);
  const h01 = at(iz + 1, ix);
  const h11 = at(iz + 1, ix + 1);
  const a = h00 + (h10 - h00) * tx;
  const b = h01 + (h11 - h01) * tx;
  return a + (b - a) * tz;
}

function pointInPolygon2(x: number, z: number, pts: ReadonlyArray<readonly [number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const zi = pts[i][1];
    const xj = pts[j][0];
    const zj = pts[j][1];
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** Resolves any authored `surfaceZones` friction/material override at world `(x, z)`. */
export function resolvePaintedSurface(
  zones: readonly SurfaceZoneSpec[] | undefined,
  x: number,
  z: number,
): { surfaceId: SurfaceMaterialID; frictionMul?: number; rollingResistance?: number } | null {
  if (!zones || zones.length === 0) return null;
  for (let i = zones.length - 1; i >= 0; i--) {
    const zSpec = zones[i];
    if (zSpec.rect) {
      const [x0, z0, x1, z1] = zSpec.rect;
      if (x >= x0 && x <= x1 && z >= z0 && z <= z1) {
        return {
          surfaceId: zSpec.surfaceId,
          frictionMul: zSpec.frictionMul,
          rollingResistance: zSpec.rollingResistance,
        };
      }
    }
    if (zSpec.points && zSpec.points.length >= 3 && pointInPolygon2(x, z, zSpec.points)) {
      return {
        surfaceId: zSpec.surfaceId,
        frictionMul: zSpec.frictionMul,
        rollingResistance: zSpec.rollingResistance,
      };
    }
  }
  return null;
}

/**
 * Houdini-style procedural spline sweep: builds banked/cambered road slices,
 * kerbs/rumble strips, continuous guardrails, terrain skirts, and spline-scattered
 * props automatically whenever a road spline is authored or reshaped.
 */
export function generateTrackSweep(
  spec: RoadSweepOptions,
  elevation?: ElevationGrid,
  halfExtent = 1000,
): TrackSweepResult {
  const surfaceId: SurfaceMaterialID = spec.surfaceId ?? 'dry_asphalt';
  const pts = expandPath(spec.points, spec.curveRadiusM ?? 0);
  const hw = spec.widthM * 0.5;
  const bankRad = ((spec.bankDeg ?? 0) * Math.PI) / 180;
  const camberH = Math.tan(((spec.camberDeg ?? 0) * Math.PI) / 180) * hw;

  const sections: SweepCrossSection[] = [];
  let arcDistM = 0;

  for (let i = 0; i < pts.length; i++) {
    const [x, z, py] = pts[i];
    const groundY = sampleElevationHeight(elevation, x, z, halfExtent);
    const y = Math.max(groundY, py);

    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    if (i > 0) {
      arcDistM += Math.hypot(x - pts[i - 1][0], z - pts[i - 1][1]);
    }
    const tx = next[0] - prev[0];
    const tz = next[1] - prev[1];
    const tl = Math.hypot(tx, tz) || 1;
    // Right perpendicular on XZ plane matching road tangent (tx, tz).
    const rx = -tz / tl;
    const rz = tx / tl;

    // Fade banking smoothly at the ends so entrances/exits join level ground cleanly.
    const endFade = i === 0 || i === pts.length - 1 ? 0 : i === 1 || i === pts.length - 2 ? 0.55 : 1;
    const localBank = bankRad * endFade;
    const dy = Math.sin(localBank) * hw;
    const dxz = Math.cos(localBank) * hw;
    const nLen = Math.hypot(-rx * Math.sin(localBank), Math.cos(localBank), -rz * Math.sin(localBank)) || 1;

    sections.push({
      center: { x, y, z },
      crownCenter: { x, y: y + camberH, z },
      leftEdge: { x: x - rx * dxz, y: y - dy, z: z - rz * dxz },
      rightEdge: { x: x + rx * dxz, y: y + dy, z: z + rz * dxz },
      normal: {
        x: (-rx * Math.sin(localBank)) / nLen,
        y: Math.cos(localBank) / nLen,
        z: (-rz * Math.sin(localBank)) / nLen,
      },
      rightDir: { x: rx, y: 0, z: rz },
      arcDistM,
      bankRad: localBank,
    });
  }

  const kerbSegments: SweepStripSegment[] = [];
  const guardrailSegments: SweepStripSegment[] = [];
  const terrainSkirtSegments: SweepStripSegment[] = [];

  const kerbW = 0.75;
  const kerbRise = 0.04;
  const railOffset = 0.45;
  const railH = 0.85;
  const skirtOutM = 3.2;

  for (let i = 0; i + 1 < sections.length; i++) {
    const a = sections[i];
    const b = sections[i + 1];

    if (spec.kerbs && spec.kerbs !== 'none') {
      const doLeft = spec.kerbs === 'both' || spec.kerbs === 'inner';
      const doRight = spec.kerbs === 'both';
      if (doLeft) {
        kerbSegments.push({
          aLeft: { x: a.leftEdge.x - a.rightDir.x * kerbW, y: a.leftEdge.y + kerbRise, z: a.leftEdge.z - a.rightDir.z * kerbW },
          aRight: a.leftEdge,
          bLeft: { x: b.leftEdge.x - b.rightDir.x * kerbW, y: b.leftEdge.y + kerbRise, z: b.leftEdge.z - b.rightDir.z * kerbW },
          bRight: b.leftEdge,
          normal: a.normal,
          surfaceId: 'rumble_strip',
        });
      }
      if (doRight) {
        kerbSegments.push({
          aLeft: a.rightEdge,
          aRight: { x: a.rightEdge.x + a.rightDir.x * kerbW, y: a.rightEdge.y + kerbRise, z: a.rightEdge.z + a.rightDir.z * kerbW },
          bLeft: b.rightEdge,
          bRight: { x: b.rightEdge.x + b.rightDir.x * kerbW, y: b.rightEdge.y + kerbRise, z: b.rightEdge.z + b.rightDir.z * kerbW },
          normal: a.normal,
          surfaceId: 'rumble_strip',
        });
      }
    }

    if (spec.guardrails && spec.guardrails !== 'none') {
      const doRight = spec.guardrails === 'both' || spec.guardrails === 'outer';
      const doLeft = spec.guardrails === 'both';
      if (doRight) {
        guardrailSegments.push({
          aLeft: { x: a.rightEdge.x + a.rightDir.x * railOffset, y: a.rightEdge.y, z: a.rightEdge.z + a.rightDir.z * railOffset },
          aRight: { x: a.rightEdge.x + a.rightDir.x * railOffset, y: a.rightEdge.y + railH, z: a.rightEdge.z + a.rightDir.z * railOffset },
          bLeft: { x: b.rightEdge.x + b.rightDir.x * railOffset, y: b.rightEdge.y, z: b.rightEdge.z + b.rightDir.z * railOffset },
          bRight: { x: b.rightEdge.x + b.rightDir.x * railOffset, y: b.rightEdge.y + railH, z: b.rightEdge.z + b.rightDir.z * railOffset },
          normal: { x: -a.rightDir.x, y: 0, z: -a.rightDir.z },
          surfaceId: 'metal_guardrail',
        });
      }
      if (doLeft) {
        guardrailSegments.push({
          aLeft: { x: a.leftEdge.x - a.rightDir.x * railOffset, y: a.leftEdge.y + railH, z: a.leftEdge.z - a.rightDir.z * railOffset },
          aRight: { x: a.leftEdge.x - a.rightDir.x * railOffset, y: a.leftEdge.y, z: a.leftEdge.z - a.rightDir.z * railOffset },
          bLeft: { x: b.leftEdge.x - b.rightDir.x * railOffset, y: b.leftEdge.y + railH, z: b.leftEdge.z - b.rightDir.z * railOffset },
          bRight: { x: b.leftEdge.x - b.rightDir.x * railOffset, y: b.leftEdge.y, z: b.leftEdge.z - b.rightDir.z * railOffset },
          normal: a.rightDir,
          surfaceId: 'metal_guardrail',
        });
      }
    }

    if (spec.terrainSkirt) {
      const ayL = sampleElevationHeight(elevation, a.leftEdge.x - a.rightDir.x * skirtOutM, a.leftEdge.z - a.rightDir.z * skirtOutM, halfExtent);
      const byL = sampleElevationHeight(elevation, b.leftEdge.x - b.rightDir.x * skirtOutM, b.leftEdge.z - b.rightDir.z * skirtOutM, halfExtent);
      terrainSkirtSegments.push({
        aLeft: { x: a.leftEdge.x - a.rightDir.x * skirtOutM, y: ayL, z: a.leftEdge.z - a.rightDir.z * skirtOutM },
        aRight: a.leftEdge,
        bLeft: { x: b.leftEdge.x - b.rightDir.x * skirtOutM, y: byL, z: b.leftEdge.z - b.rightDir.z * skirtOutM },
        bRight: b.leftEdge,
        normal: { x: 0, y: 1, z: 0 },
        surfaceId: 'grass',
      });

      const ayR = sampleElevationHeight(elevation, a.rightEdge.x + a.rightDir.x * skirtOutM, a.rightEdge.z + a.rightDir.z * skirtOutM, halfExtent);
      const byR = sampleElevationHeight(elevation, b.rightEdge.x + b.rightDir.x * skirtOutM, b.rightEdge.z + b.rightDir.z * skirtOutM, halfExtent);
      terrainSkirtSegments.push({
        aLeft: a.rightEdge,
        aRight: { x: a.rightEdge.x + a.rightDir.x * skirtOutM, y: ayR, z: a.rightEdge.z + a.rightDir.z * skirtOutM },
        bLeft: b.rightEdge,
        bRight: { x: b.rightEdge.x + b.rightDir.x * skirtOutM, y: byR, z: b.rightEdge.z + b.rightDir.z * skirtOutM },
        normal: { x: 0, y: 1, z: 0 },
        surfaceId: 'grass',
      });
    }
  }

  // Spline prop scattering along outer edge at regular arc-length intervals.
  const scatteredProps: SweepScatteredProp[] = [];
  if (spec.scatter && sections.length >= 2) {
    const step = Math.max(4, spec.scatter.spacingM);
    let nextSample = step * 0.5;
    for (let i = 0; i + 1 < sections.length; i++) {
      const a = sections[i];
      const b = sections[i + 1];
      const segLen = b.arcDistM - a.arcDistM;
      if (segLen <= 1e-4) continue;
      while (nextSample <= b.arcDistM) {
        const t = (nextSample - a.arcDistM) / segLen;
        const px = a.rightEdge.x + (b.rightEdge.x - a.rightEdge.x) * t + a.rightDir.x * 1.1;
        const py = a.rightEdge.y + (b.rightEdge.y - a.rightEdge.y) * t;
        const pz = a.rightEdge.z + (b.rightEdge.z - a.rightEdge.z) * t + a.rightDir.z * 1.1;
        const yawRad = Math.atan2(-(b.center.x - a.center.x), -(b.center.z - a.center.z));
        scatteredProps.push({ prefab: spec.scatter.prefab, x: px, y: py, z: pz, yawRad });
        nextSample += step;
      }
    }
  }

  return {
    surfaceId,
    sections,
    kerbSegments,
    guardrailSegments,
    terrainSkirtSegments,
    scatteredProps,
    totalLengthM: arcDistM,
  };
}
