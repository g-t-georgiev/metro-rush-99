import { SweepStripSegment, TrackSweepResult } from '@metro/sim/game/trackSweep';
import { createBuilder, MeshData, RGB } from './mesh';

export interface SweptRoadMeshes {
  roadSurface: MeshData;
  kerbs: MeshData | null;
  guardrails: MeshData | null;
  terrainSkirts: MeshData | null;
}

function buildStripMesh(segments: readonly SweepStripSegment[], color: RGB, uScale = 1, vScale = 0.25): MeshData | null {
  if (segments.length === 0) return null;
  const b = createBuilder();
  for (const seg of segments) {
    const len = Math.hypot(seg.bLeft.x - seg.aLeft.x, seg.bLeft.z - seg.aLeft.z);
    b.addQuad(seg.aLeft, seg.aRight, seg.bRight, seg.bLeft, seg.normal, color, uScale, Math.max(0.5, len * vScale));
  }
  return b.build();
}

/**
 * Converts a procedural `TrackSweepResult` into renderable WebGL2 `MeshData` layers
 * with banked cross-section normals, crown camber geometry, kerbs, guardrails, and terrain skirts.
 */
export function buildSweptRoadMeshes(sweep: TrackSweepResult): SweptRoadMeshes {
  const roadB = createBuilder();
  const white: RGB = [1, 1, 1];
  const secs = sweep.sections;

  for (let i = 0; i + 1 < secs.length; i++) {
    const a = secs[i];
    const b = secs[i + 1];
    const vLen = Math.max(0.5, (b.arcDistM - a.arcDistM) / 14);
    // Left half (leftEdge -> crownCenter) and right half (crownCenter -> rightEdge) support road camber crown.
    roadB.addQuad(a.leftEdge, a.crownCenter, b.crownCenter, b.leftEdge, a.normal, white, 0.5, vLen);
    roadB.addQuad(a.crownCenter, a.rightEdge, b.rightEdge, b.crownCenter, a.normal, white, 0.5, vLen);
  }

  return {
    roadSurface: roadB.build(),
    kerbs: buildStripMesh(sweep.kerbSegments, [0.95, 0.24, 0.2], 1, 0.5),
    guardrails: buildStripMesh(sweep.guardrailSegments, [0.78, 0.82, 0.88], 1, 0.2),
    terrainSkirts: buildStripMesh(sweep.terrainSkirtSegments, [0.36, 0.58, 0.3], 1, 0.2),
  };
}
