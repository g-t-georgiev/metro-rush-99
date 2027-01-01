import { flatLength } from '../../engine/math';
import type { CitySim } from '../../game/citySim';
import { STREET_RULES } from '../../game/content/streetRules';
import { trafficWays } from '../../game/oneWay';
import { TownTrips } from '../../game/townTrips';
import type { TownExits } from '../../game/townExits';
import type { RouteFollowerComponent, TrafficBrainComponent } from '../components';

const RULES = STREET_RULES.trips;

/** A number 0..1 out of three whole ones. */
function chance(a: number, b: number, c: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35) ^ Math.imul(c + 1, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** How far (x, z) is from the straight line between two points, m. */
function besideLine(a: { x: number; z: number }, b: { x: number; z: number }, x: number, z: number): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
  return flatLength(a.x + dx * t - x, a.z + dz * t - z);
}

/**
 * Gives each driver somewhere to go (townTrips.ts) and says what a way on at a
 * junction adds to the trip. Of a few places it takes the one whose way there
 * leads past the player, so that the streets they see stay as busy.
 */
export class TripPlanner {
  private trips: TownTrips | null = null;
  private madeFor: CitySim['roadGraph'] | null = null;
  private city!: CitySim;
  private readonly player = { x: 0, z: 0 };

  /** Call once a step. */
  public begin(city: CitySim, exits: TownExits, player: { x: number; z: number }): void {
    this.city = city;
    this.player.x = player.x;
    this.player.z = player.z;
    if (this.madeFor !== city.roadGraph) {
      this.madeFor = city.roadGraph;
      this.trips = new TownTrips(city.roadGraph, exits.byNode.keys(), RULES);
    }
    this.trips!.step();
  }

  /** Gives the driver a new place once they are there, or when the one they have is of no use any more. */
  public keep(id: number, brain: TrafficBrainComponent, route: Readonly<RouteFollowerComponent>): void {
    const trips = this.trips!;
    if (trips.open === 0) return;
    const at = route.targetNodeId;
    const node = this.city.roadGraph.nodes[at];
    if (!node) return;
    if (brain.trip >= 0) {
      const place = this.city.roadGraph.nodes[trips.places[brain.trip]];
      const left = trips.from(at, brain.trip);
      // Out of town: all the way to the end of the road.
      const there = place.neighbors.length === 1 ? left === 0 : left < RULES.arriveM;
      if (!there && left < Infinity) {
        if (flatLength(node.x - this.player.x, node.z - this.player.z) < RULES.awayM) {
          brain.tripAway = false;
          return;
        }
        // It leaves the part of town the player is in: somebody else has to come by, so it turns up again.
        if (brain.tripAway || besideLine(node, place, this.player.x, this.player.z) < RULES.pastM) return;
      }
    }
    brain.tripCount++;
    brain.tripAway = flatLength(node.x - this.player.x, node.z - this.player.z) >= RULES.awayM;
    let best = -1;
    let least = Infinity;
    for (let k = 0; k < RULES.choices; k++) {
      const place = Math.floor(chance(id, brain.tripCount, k) * trips.open);
      const m = trips.from(at, place);
      if (place === brain.trip || m < RULES.leastM || m === Infinity) continue;
      const past = besideLine(node, this.city.roadGraph.nodes[trips.places[place]], this.player.x, this.player.z);
      if (past < least) [least, best] = [past, place];
    }
    brain.trip = best;
  }

  /**
   * What it costs the driver to go on from `at` to `to`, where the turn itself
   * costs `turn`. No trip is worth a turn the vehicle does not fit through:
   * that counts for more than the longest detour.
   */
  public cost(brain: Readonly<TrafficBrainComponent>, cameFrom: number, at: number, to: number, turn: number): number {
    if (brain.trip < 0) return turn;
    return turn * (1 + RULES.mostDetourM * RULES.detourCost) + this.detour(brain, cameFrom, at, to) * RULES.detourCost;
  }

  /** How much further it is that way than by the shortest one on, m. */
  private detour(brain: Readonly<TrafficBrainComponent>, cameFrom: number, at: number, to: number): number {
    const trips = this.trips!;
    let shortest = Infinity;
    for (const n of trafficWays(this.city.roadGraph.nodes[at])) if (n !== cameFrom) shortest = Math.min(shortest, trips.via(at, n, brain.trip));
    if (shortest === Infinity) return 0;
    return Math.min(RULES.mostDetourM, trips.via(at, to, brain.trip) - shortest);
  }
}
