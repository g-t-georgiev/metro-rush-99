import type { Level, StreetRules } from '@metro/content';
import type { StaticCollider } from '../engine/physics';
import type { CitySim } from './citySim';
import { approachOf } from './junctions';
import { type CityRoadEdge, distanceToEdge, edgesNear } from './roadNetwork';
import { fullestCurb } from './streetFullness';
import { onShortcut } from './shortcuts';
import { isSpotClear } from './spotClear';

/** The lane beside a parked car is at least this far from it, middle to middle: drivers queue behind whatever stands nearer. */
const PASSING_M = 3;
/** Half the width of a parked car, m. */
const CAR_HALF_M = 0.95;
/** Room kept from the end of a road that just stops. */
const DEAD_END_M = 25;
/** Nothing solid this near the middle of a place, nor anything loose, m. */
const SOLID_CLEAR_M = 1.6;
const LOOSE_CLEAR_M = 3.2;
/** Room kept from a way across open ground, whose end is at the curb. */
const SHORTCUT_CLEAR_M = 3.5;
/** Raised roads and their ramps have no curb. */
const GROUND_M = 0.05;

export interface CurbSpot {
  x: number;
  z: number;
  headingRad: number;
  /** The road it is on, the way cars drive past it. */
  from: number;
  to: number;
  /** To the right of the road's middle, m; below 0 on the left side of a one-way road. */
  rightM: number;
  /** 0..1: it is only ever taken while the share of places taken is higher than this. */
  rank: number;
}

type Rules = StreetRules['parked'];

/** Somewhere no car parks within `clearM`. */
export interface KeptClear {
  x: number;
  z: number;
  clearM: number;
}

/** The places missions use, and more room round where they start. */
export function missionPlaces(level: Readonly<Level>, rules: Readonly<Rules>): KeptClear[] {
  const starts = new Set(level.missions.flatMap((m) => [m.start, ...(m.steps ?? []).map((s) => s.start)]));
  return level.entities.flatMap((e) => (e.kind === 'marker' ? [{ x: e.at[0], z: e.at[2], clearM: starts.has(e.id) ? rules.startM : rules.missionM }] : []));
}

/** 0..1 out of whole numbers, the same every time. */
function share(a: number, b: number, c: number): number {
  let h = Math.imul(a + 1, 0x85ebca6b) ^ Math.imul(b + 7, 0xc2b2ae35) ^ Math.imul(c + 13, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/**
 * Where cars park: at the curb of streets wide enough that the lane beside
 * stays free for a bus, clear of junctions, crossings, other roads and every
 * place a mission uses. Only a share of the places is ever taken, always the
 * same ones: a higher share keeps those of a lower one (`rank`). Each road's places are worked out when first asked for.
 */
export class CurbSpots {
  /** The streets with room for parked cars. */
  public readonly streets: readonly CityRoadEdge[];
  private readonly spots = new Map<CityRoadEdge, readonly CurbSpot[]>();
  private readonly scratch: StaticCollider[] = [];

  /** `keepClear` are the places missions use; `mostTaken` is the highest share that is ever asked for. */
  constructor(
    private readonly city: CitySim,
    private readonly keepClear: readonly KeptClear[],
    private readonly rules: Rules,
    private readonly mostTaken = fullestCurb(rules).share,
  ) {
    const { nodes, edges } = city.roadGraph;
    this.streets = (edges ?? []).filter((e) => {
      const flat = (nodes[e.a].y ?? 0) <= GROUND_M && (nodes[e.b].y ?? 0) <= GROUND_M;
      return flat && !e.freeway && e.laneOffsetM !== undefined && this.rightOf(e) - e.laneOffsetM >= PASSING_M && e.halfWidth + this.rightOf(e) - CAR_HALF_M >= rules.freeM;
    });
  }

  private rightOf(e: CityRoadEdge): number {
    return e.halfWidth - this.rules.curbM;
  }

  /** The places along one street, up to the highest share. */
  public along(e: CityRoadEdge): readonly CurbSpot[] {
    let found = this.spots.get(e);
    if (!found) {
      const list: CurbSpot[] = [];
      const { a, b } = e;
      this.oneSide(e, a, b, 1, list);
      if (2 * (this.rightOf(e) - CAR_HALF_M) >= this.rules.freeM) {
        if (e.oneWay) this.oneSide(e, a, b, -1, list);
        else this.oneSide(e, b, a, 1, list);
      }
      this.spots.set(e, (found = list));
    }
    return found;
  }

  private oneSide(e: CityRoadEdge, from: number, to: number, side: 1 | -1, out: CurbSpot[]): void {
    const { nodes } = this.city.roadGraph;
    const [a, b] = [nodes[from], nodes[to]];
    const length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const [ux, uz] = [(b.x - a.x) / length, (b.z - a.z) / length];
    const rightM = this.rightOf(e) * side;
    const { spacingM } = this.rules;
    const [lo, hi] = [this.endRoom(to, from), length - this.endRoom(from, to)];
    for (let k = 0; lo + (k + 0.5) * spacingM <= hi - spacingM / 2; k++) {
      const rank = share(from * 2 + (side > 0 ? 0 : 1), to, k);
      if (rank >= this.mostTaken) continue;
      const at = lo + (k + 0.5) * spacingM;
      const x = a.x + ux * at - uz * rightM;
      const z = a.z + uz * at + ux * rightM;
      if (this.isFree(e, x, z)) out.push({ x, z, headingRad: Math.atan2(-ux, -uz), from, to, rightM, rank });
    }
  }

  /** How much of the road from `from` to `to` to leave free at its far end. */
  private endRoom(from: number, to: number): number {
    const { nodes } = this.city.roadGraph;
    if (nodes[to].neighbors.length < 2) return DEAD_END_M;
    const approach = approachOf(this.city.roadGraph, from, to);
    if (!approach) return this.rules.junctionM;
    const stopM = Number.isFinite(approach.stopM) ? approach.stopM : DEAD_END_M;
    return Math.max(0, stopM + this.rules.junctionM - approach.beyondM);
  }

  private isFree(e: CityRoadEdge, x: number, z: number): boolean {
    const { city } = this;
    const { nodes, edges } = city.roadGraph;
    const near = (p: { x: number; z: number }, m: number): boolean => (p.x - x) ** 2 + (p.z - z) ** 2 < m * m;
    if (this.keepClear.some((p) => near(p, p.clearM))) return false;
    if (onShortcut(city.shortcuts ?? [], x, z, SHORTCUT_CLEAR_M)) return false;
    if (edgesNear(nodes, edges!, x, z).some((o) => o !== e && distanceToEdge(nodes, o, x, z) < o.halfWidth + 1)) return false;
    if (city.getSurfaceAt(x, z) === 'water' || Math.abs(city.groundHeightAt(x, z, 0.5)) > GROUND_M * 4) return false;
    if (city.bake.props.some((p) => near(p, LOOSE_CLEAR_M))) return false;
    return isSpotClear(city, x, 0.6, z, SOLID_CLEAR_M, this.scratch);
  }
}
