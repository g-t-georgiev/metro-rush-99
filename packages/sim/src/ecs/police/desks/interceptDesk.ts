import { atHeat } from '@metro/content';
import type { ECSWorld, EntityId } from '@metro/shared';
import { flatLength } from '../../../engine/math';
import type { CitySim } from '../../../game/citySim';
import { type JunctionAhead, junctionsAhead, type PatrolPose, roadUnder, sideStreetSpots } from '../../../game/policeTactics';
import { edgesNear } from '../../../game/roadNetwork';
import { DEFAULT_RIDE_M } from '../../aiSystems';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '../../components';
import { CityResource } from '../../resources';
import type { PoliceControlRoom } from '../policeControlRoom';
import { type PoliceState, replan } from '../policeState';
import { inTeam } from './teamDesk';

/** Slower than this nobody can tell which way the player goes on, m/s. */
const GOING_MS = 3;

/** How far a cop has to drive to a junction, m. */
export type RoadTo = (city: CitySim, from: Readonly<{ x: number; y: number; z: number }>, headingRad: number, to: JunctionAhead['node']) => number;

interface Chance {
  id: EntityId;
  place: JunctionAhead;
  /** How long before the player it would be there if it could go in a straight line, s. */
  spareSec: number;
}

/**
 * Sends a cop who is far from the player, or a free one where the chase is short
 * of cars, round by other streets to a junction
 * ahead of them, if it gets there first, and calls it back once they have
 * passed or turned off. A car that is brought back to the chase out of sight may
 * come out of a side street there. It goes by where a cop or the helicopter saw the player
 * last, never by where they really are. `CutOff` drives it.
 */
export class InterceptDesk {
  public readonly name = 'PoliceInterceptDesk';
  private lookSec = 0;
  /** Which chance it works out next, so that one that fails does not keep it from the others. */
  private turn = 0;
  private ahead: readonly JunctionAhead[] = [];

  /** Whether another one may be sent now. */
  private wanted = false;

  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {}

  public update(world: ECSWorld, { dt }: { dt: number }, roadTo: RoadTo): void {
    const { state: s } = this;
    const { intercept } = s.tuning;
    s.interceptRestSec = Math.max(0, s.interceptRestSec - dt);
    this.lookSec -= dt;
    const looks = this.lookSec <= 0;
    const { city } = world.requireResource(CityResource);
    if (looks) {
      this.lookSec = intercept.everySec;
      // One who slows down for a corner has not turned off yet.
      if (!s.anyChasing || this.playerMs() >= GOING_MS) this.ahead = this.placesAhead(city);
    }
    let out = 0;
    for (const id of s.step.cops) {
      const p = world.requireComponent(id, PoliceBrainComponent);
      if (p.cutNode < 0) continue;
      if (this.goesOn(world, id, p, dt)) out++;
      else this.letGo(p);
    }
    this.wanted = (s.step.felt || (s.anyChasing && s.hiddenSec < intercept.trustSec)) && s.interceptRestSec === 0 && this.playerMs() >= intercept.minPlayerMs && out < atHeat(intercept.cars, s.heatLevel);
    if (looks && this.wanted) this.send(world, city, roadTo);
  }

  /**
   * For a car that is to be brought back to the chase (`PoliceRecoverySystem`): a
   * place down a side street of a junction ahead, where `free` allows it, near
   * enough to be there first; null if nobody is to cut the player off now.
   */
  public sideStreet(world: ECSWorld, { roadGraph: { nodes } }: CitySim, free: (x: number, z: number) => boolean): { spot: PatrolPose; place: JunctionAhead } | null {
    if (!this.wanted) return null;
    const { sideM } = this.state.tuning.intercept;
    const readySec = this.readySec();
    for (const place of this.places(world)) {
      if (this.spareSec(place, sideM) < readySec) continue;
      const spot = sideStreetSpots(nodes, place, sideM).find(({ x, z }) => free(x, z));
      if (spot) return { spot, place };
    }
    return null;
  }

  /** Has a cop on the chase cut the player off there. */
  public take(world: ECSWorld, id: EntityId, { node: { id: node, x, y = 0, z } }: JunctionAhead): void {
    const p = world.requireComponent(id, PoliceBrainComponent);
    replan(p);
    Object.assign(p, { cutNode: node, cutX: x, cutY: y + DEFAULT_RIDE_M, cutZ: z, cutSec: 0, cutLostSec: 0 });
    this.wanted = false;
    this.state.interceptRestSec = this.state.tuning.intercept.againSec;
    this.control.report(world, 'cut-off', { x, y: y + DEFAULT_RIDE_M, z }, id);
  }

  /** The junctions down the street the player was last seen driving along. */
  private placesAhead({ roadGraph: { nodes, edges } }: CitySim): readonly JunctionAhead[] {
    const { state: s } = this;
    const { intercept } = s.tuning;
    const ms = this.playerMs();
    if (!s.anyChasing || !edges || Math.max(...intercept.cars) === 0) return [];
    const road = roadUnder({ nodes, edges: edgesNear(nodes, edges, s.seenX, s.seenZ) }, s.seenX, s.seenY, s.seenZ, s.seenVx / ms, s.seenVz / ms);
    return road ? junctionsAhead(nodes, road, s.seenX, s.seenZ, intercept.aheadM[1]) : [];
  }

  /** How fast the player was when last seen, m/s. */
  private playerMs(): number {
    return flatLength(this.state.seenVx, this.state.seenVz);
  }

  private goesOn(world: ECSWorld, id: EntityId, p: PoliceBrainComponent, dt: number): boolean {
    const { state: s } = this;
    const { graceSec, staySec } = s.tuning.intercept;
    // One who meets them head on does what FrontDesk says.
    if (!p.chasing || p.roadblock || p.wrecked || inTeam(s, id) || p.front === 'swing' || p.front === 'hold' || p.front === 'ram') return false;
    if (s.arresting || s.playerStands || p.cutSec > staySec || s.hiddenSec > staySec || !world.requireComponent(id, ActiveComponent).active) return false;
    p.cutLostSec = this.ahead.some(({ node }) => node.id === p.cutNode) ? 0 : p.cutLostSec + dt;
    return p.cutLostSec <= graceSec;
  }

  private letGo(p: PoliceBrainComponent): void {
    p.cutNode = -1;
    replan(p);
  }

  private send(world: ECSWorld, city: CitySim, roadTo: RoadTo): void {
    const { state: s } = this;
    const { intercept } = s.tuning;
    const chances = this.chances(world);
    for (let i = 0; i < Math.min(intercept.tries, chances.length); i++) {
      const { id, place } = chances[this.turn++ % chances.length];
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      if (this.spareSec(place, roadTo(city, body.position, body.headingRad, place.node)) < this.readySec()) continue;
      if (!world.requireComponent(id, PoliceBrainComponent).chasing) {
        if (!this.control.operators.take('car')) return;
        this.control.chase.join(world, id, 'called');
      }
      this.take(world, id, place);
      return;
    }
  }

  /** The junctions where one could stand now: not too near, and nobody else there. */
  private places(world: ECSWorld): JunctionAhead[] {
    const { state: s } = this;
    const { aheadM: [leastM], clearM } = s.tuning.intercept;
    const taken: { x: number; z: number }[] = s.roadblock ? [s.roadblock.site] : [];
    for (const id of s.step.cops) {
      const { cutNode, cutX, cutZ } = world.requireComponent(id, PoliceBrainComponent);
      if (cutNode >= 0) taken.push({ x: cutX, z: cutZ });
    }
    return this.ahead.filter(({ node, alongM }) => alongM >= leastM && !taken.some(({ x, z }) => flatLength(node.x - x, node.z - z) < clearM));
  }

  /** Who could be where before the player, going by the straight line: those with the most time to spare first. */
  private chances(world: ECSWorld): Chance[] {
    const { state: s } = this;
    const { fromM } = s.tuning.intercept;
    const readySec = this.readySec();
    const places = this.places(world);
    // All by where the player was last seen: where they really are is not known.
    const awayM = (id: EntityId): number => {
      const { x, z } = world.requireComponent(id, KinematicBodyComponent).body.position;
      return flatLength(x - s.seenX, z - s.seenZ);
    };
    const nearestM = Math.min(...s.chaseCandidates.map((c) => awayM(c.id)));
    const chances: Chance[] = [];
    // With a car missing in the chase, a free one may be called for this.
    const short = !s.step.escape && s.chaseCandidates.length < s.wantedCars;
    for (const id of s.step.cops) {
      const p = world.requireComponent(id, PoliceBrainComponent);
      if (p.reserve || p.wrecked || p.roadblock || !(p.chasing || short) || !world.requireComponent(id, ActiveComponent).active) continue;
      const { x, z } = world.requireComponent(id, KinematicBodyComponent).body.position;
      const dist = awayM(id);
      // Somebody has to stay behind them.
      if (dist < fromM || (p.chasing && dist <= nearestM) || p.cutNode >= 0 || p.front !== 'none' || p.gapPart !== 'none' || p.outSec > 0 || inTeam(s, id)) continue;
      for (const place of places) {
        const spareSec = this.spareSec(place, flatLength(place.node.x - x, place.node.z - z));
        if (spareSec >= readySec) chances.push({ id, place, spareSec });
      }
    }
    return chances.sort((a, b) => b.spareSec - a.spareSec || a.id - b.id);
  }

  /** How long before the player somebody has to be there, s: the longer ago they were seen, the less is sure. */
  private readySec(): number {
    const { hiddenSec, tuning: { intercept } } = this.state;
    return intercept.readySec + intercept.doubt * hiddenSec;
  }

  /** How long before the player somebody is there who has `wayM` to drive, s. */
  private spareSec({ alongM }: JunctionAhead, wayM: number): number {
    const { state: s } = this;
    const { chase, intercept } = s.tuning;
    return alongM / Math.max(intercept.expectMs, this.playerMs()) - s.hiddenSec - wayM / (chase.speedMs * atHeat(chase.heatFactor, s.heatLevel) * intercept.paceShare);
  }
}
