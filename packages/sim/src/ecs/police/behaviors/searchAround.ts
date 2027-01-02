import type { ECSWorld, EntityId } from '@metro/shared';
import { flatLength, type Vec3 } from '../../../engine/math';
import type { CityRoadNode } from '../../../game/cityBake';
import type { CitySim } from '../../../game/citySim';
import { streetEnd, trustIn } from '../../../game/escapeStreets';
import { nearestRoadNode } from '../../../game/roadRoute';
import { DEFAULT_RIDE_M } from '../../aiSystems';
import { KinematicBodyComponent, type PoliceBrainComponent } from '../../components';
import type { PoliceDriving } from '../policeDriving';
import type { PoliceState } from '../policeState';
import type { CopTurn, PoliceBehavior } from './behavior';

/** Each cop looks a different way round, and each leg yet another (radians; the golden angle never repeats). */
const SEARCH_TURN_RAD = 2.4;

/** With nobody seeing the player it looks for them: where they were last seen heading, then ever further round that. While somebody does, it notes where. */
export class SearchAround implements PoliceBehavior {
  public readonly name = 'search-around';
  private readonly place = { x: 0, y: 0, z: 0 };

  constructor(private readonly state: PoliceState, private readonly driving: PoliceDriving) {}

  public drive(cop: CopTurn): boolean {
    const { state: s } = this;
    const { city, brain: p, kin, steer, cornerAccel, dt } = cop;
    if (s.step.felt) {
      const { x, y, z } = s.step.player.position;
      [p.lastKnownX, p.lastKnownY, p.lastKnownZ] = [x, y, z];
      return false;
    }
    const place = this.searchPlace(cop);
    const wp = this.driving.chaseWaypoint(city, p, kin, place.x, place.y, place.z, dt, s.rules.chase);
    steer.seek(wp.x, wp.z, Math.min(s.tuning.search.speedMs, this.driving.limitMs), 3.2, cornerAccel);
    return true;
  }

  /** The end of a street near there by which the player got away before, if they count on it. */
  private usualWay(nodes: CitySim['roadGraph']['nodes'], turn: number): number | null {
    const { state: s } = this;
    const { learn } = s.tuning;
    if (learn.streets === 0) return null;
    const near = s.exits.filter((e) => flatLength(nodes[e.at].x - s.seenX, nodes[e.at].z - s.seenZ) < learn.searchM);
    const exit = near[turn % Math.max(1, near.length)];
    return exit && s.random() < trustIn(exit, learn) ? streetEnd(nodes, exit.at, exit.to) : null;
  }

  /** A junction on the other side of where the player was last seen, for the second nearest cop: it comes to that place from there, as the nearest does from here. Null for all others. */
  private farSide(world: ECSWorld, city: CitySim, me: EntityId): Readonly<CityRoadNode> | null {
    const { state: s } = this;
    const near = s.chaseCandidates
      .map(({ id }) => ({ id, at: world.requireComponent(id, KinematicBodyComponent).body.position }))
      .map(({ id, at }) => ({ id, at, offM: flatLength(at.x - s.seenX, at.z - s.seenZ) }))
      .sort((a, b) => a.offM - b.offM || a.id - b.id);
    if (near[1]?.id !== me || near[0].offM < 1) return null;
    const { at, offM } = near[0];
    const { sideM } = s.tuning.search;
    const node = city.roadGraph.nodes[nearestRoadNode(city.roadGraph, s.seenX + ((s.seenX - at.x) / offM) * sideM, s.seenZ + ((s.seenZ - at.z) / offM) * sideM, s.seenY - DEFAULT_RIDE_M)];
    // With no road on that side it is no use.
    return node && (node.x - s.seenX) * (s.seenX - at.x) + (node.z - s.seenZ) * (s.seenZ - at.z) > 0 ? node : null;
  }

  /** Where a cop looks for a player nobody sees: where they were last seen heading, from two sides, then junctions ever further round that. */
  private searchPlace({ world, city, id, brain: p, index, body, dt }: CopTurn): Readonly<Vec3> {
    const { state: s } = this;
    const { nodes } = city.roadGraph;
    const { startM, growMs, maxM, guessSec, sidesSec, reachedM, legSec } = s.tuning.search;
    p.searchLegSec += dt;
    let there = flatLength(p.lastKnownX - body.position.x, p.lastKnownZ - body.position.z) < reachedM;
    if (p.searchLeg === 0) p.searchSided = p.searchRound = false;
    else if (p.searchRound && (there || p.searchLegSec > legSec)) {
      // Round on the other side: now to the place itself.
      p.searchRound = there = false;
      this.searchAt(p, s.seenX + s.seenVx * guessSec, s.seenY, s.seenZ + s.seenVz * guessSec);
    } else if (p.searchLeg === 1 && !p.searchSided && s.hiddenSec >= sidesSec) {
      p.searchSided = true;
      const round = this.farSide(world, city, id);
      if (round) {
        p.searchRound = true;
        there = false;
        this.searchAt(p, round.x, (round.y ?? 0) + DEFAULT_RIDE_M, round.z);
      }
    }
    if (p.searchLeg === 0 || there || p.searchLegSec > legSec) {
      let x = s.seenX + s.seenVx * guessSec;
      let y = s.seenY;
      let z = s.seenZ + s.seenVz * guessSec;
      if (p.searchLeg > 0) {
        const reach = Math.min(maxM, startM + growMs * s.hiddenSec);
        const angle = Math.atan2(s.seenVz, s.seenVx) + (index + p.searchLeg) * SEARCH_TURN_RAD;
        x += Math.cos(angle) * reach;
        z += Math.sin(angle) * reach;
        const node = nodes[this.usualWay(nodes, index + p.searchLeg) ?? nearestRoadNode(city.roadGraph, x, z, s.seenY - DEFAULT_RIDE_M)];
        if (node) {
          ({ x, z } = node);
          y = (node.y ?? 0) + DEFAULT_RIDE_M;
        }
      }
      this.searchAt(p, x, y, z);
      p.searchLeg++;
    }
    this.place.x = p.lastKnownX;
    this.place.y = p.lastKnownY;
    this.place.z = p.lastKnownZ;
    return this.place;
  }

  private searchAt(p: PoliceBrainComponent, x: number, y: number, z: number): void {
    Object.assign(p, { lastKnownX: x, lastKnownY: y, lastKnownZ: z });
    p.searchLegSec = p.replanSec = p.sightCheckSec = 0;
  }
}
