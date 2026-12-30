import { clamp, Vec3 } from '../engine/math';
import { StaticCollider } from '../engine/physics';
import type { CitySim } from './citySim';
import { type CityRoadEdge, type EdgeBand, distanceToEdge, edgeHeightAt, edgesNear } from './roadNetwork';

export type AcousticZoneKind = 'open' | 'canyon' | 'bridge' | 'tunnel';

export interface AcousticEnvironmentState {
  kind: AcousticZoneKind;
  /** 0..1 convolution/early reflection wet mix. */
  reverbWet: number;
  /** Early wall/ceiling reflection delay in milliseconds (14..52ms). */
  earlyDelayMs: number;
  /** High-frequency absorption cutoff of reflected tails (Hz). */
  dampingHz: number;
  /** Surrounding reflective surface density (0..1). */
  wallDensity: number;
}

const colliderScratch: StaticCollider[] = [];

/** A raised road as wide as it is heard overhead, for `edgesNear`: a city has thousands, and this is asked in every step. */
interface OverheadBand extends EdgeBand {
  deck: CityRoadEdge;
}
const overheadBands = new WeakMap<readonly CityRoadEdge[], readonly OverheadBand[]>();

function bandsOf(decks: readonly CityRoadEdge[]): readonly OverheadBand[] {
  let bands = overheadBands.get(decks);
  if (!bands) overheadBands.set(decks, (bands = decks.map((deck) => ({ a: deck.a, b: deck.b, halfWidth: Math.max(8, deck.halfWidth + 2.5), deck }))));
  return bands;
}

/**
 * Queries city geometry (elevated freeway decks overhead, water/canal bridges,
 * and flanking tall buildings) to classify acoustic reflections for tunnels,
 * underpasses, bridges, and skyscraper canyons (PDF 07). Pure simulation data.
 */
export function queryAcousticSpace(
  city: Pick<CitySim, 'bake' | 'spatialGrid'>,
  pos: Readonly<Vec3>,
  forward?: Readonly<Vec3>,
): AcousticEnvironmentState {
  const { bake, spatialGrid } = city;

  // 1. Check overhead elevated decks / overpasses (tunnel / underpass reverb).
  const roadNodes = bake.roadGraph?.nodes ?? [];
  if (roadNodes.length > 0) {
    for (const band of edgesNear(roadNodes, bandsOf(bake.deckEdges), pos.x, pos.z)) {
      const deckY = edgeHeightAt(roadNodes, band.deck, pos.x, pos.z);
      if (deckY <= pos.y + 1.8) continue;
      if (distanceToEdge(roadNodes, band, pos.x, pos.z) <= band.halfWidth) {
        const clearance = clamp((deckY - pos.y) / 14, 0.2, 1);
        return {
          kind: 'tunnel',
          reverbWet: clamp(0.54 - clearance * 0.14, 0.34, 0.56),
          earlyDelayMs: 16 + clearance * 10,
          dampingHz: 2150,
          wallDensity: 0.9,
        };
      }
    }
  }

  // 2. Check bridges & elevated expressways above ground level (crisp metallic/concrete slap).
  let onBridge = pos.y >= 2.6;
  if (!onBridge) {
    for (let i = 0; i < bake.bridges.length; i++) {
      const b = bake.bridges[i];
      if (Math.abs(pos.x - b.x) <= b.lengthM * 0.5 && Math.abs(pos.z - b.z) <= b.widthM * 0.5) {
        onBridge = true;
        break;
      }
    }
  }
  if (!onBridge) {
    for (let i = 0; i < bake.waterBridges.length; i++) {
      const wb = bake.waterBridges[i];
      const cos = Math.cos(-wb.yawRad);
      const sin = Math.sin(-wb.yawRad);
      const dx = pos.x - wb.x;
      const dz = pos.z - wb.z;
      const lx = dx * cos - dz * sin;
      const lz = dx * sin + dz * cos;
      if (Math.abs(lx) <= wb.widthM * 0.55 && Math.abs(lz) <= wb.lengthM * 0.52) {
        onBridge = true;
        break;
      }
    }
  }
  if (!onBridge && bake.drawbridge) {
    const db = bake.drawbridge;
    if (Math.abs(pos.x - db.x) <= db.halfSpan + 3 && Math.abs(pos.z - db.z) <= db.width * 0.55) {
      onBridge = true;
    }
  }
  if (onBridge) {
    return {
      kind: 'bridge',
      reverbWet: 0.27,
      earlyDelayMs: 32,
      dampingHz: 3800,
      wallDensity: 0.45,
    };
  }

  // 3. Check tall flanking buildings (skyscraper canyon echoes on downtown avenues).
  let tallLeft = false;
  let tallRight = false;
  let wallScore = 0;

  if (typeof spatialGrid?.queryRadius === 'function') {
    colliderScratch.length = 0;
    const hits = spatialGrid.queryRadius(pos.x, pos.z, 32, colliderScratch);
    const fx = forward?.x ?? 0;
    const fz = forward?.z ?? 1;
    const fLen = Math.hypot(fx, fz) || 1;
    const rx = fz / fLen;
    const rz = -fx / fLen;

    for (let i = 0; i < hits.length; i++) {
      const col = hits[i];
      if (col.kind !== 'box' || col.max.y < 14) continue;
      const bx = col.turn ? col.turn.cx : (col.min.x + col.max.x) * 0.5;
      const bz = col.turn ? col.turn.cz : (col.min.z + col.max.z) * 0.5;
      const dx = bx - pos.x;
      const dz = bz - pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 44) continue;
      const sideDot = dx * rx + dz * rz;
      if (sideDot < -2) tallLeft = true;
      else if (sideDot > 2) tallRight = true;
      wallScore += clamp(col.max.y / 35, 0.25, 1) * clamp(1 - dist / 44, 0.15, 1);
    }
  }

  if ((tallLeft && tallRight) || wallScore >= 1.35) {
    const density = clamp(wallScore / 3, 0.35, 0.85);
    return {
      kind: 'canyon',
      reverbWet: 0.16 + density * 0.14,
      earlyDelayMs: 38 + (1 - density) * 10,
      dampingHz: 3200,
      wallDensity: density,
    };
  }

  return {
    kind: 'open',
    reverbWet: 0.04,
    earlyDelayMs: 48,
    dampingHz: 4600,
    wallDensity: clamp(wallScore * 0.25, 0, 0.3),
  };
}
