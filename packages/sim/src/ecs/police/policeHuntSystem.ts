import { createRng } from '@metro/content';
import { ECSWorld, EntityId, System, SystemContext } from '@metro/shared';
import { Vec3 } from '../../engine/math';
import { CitySim } from '../../game/citySim';
import { findWaysIn } from '../../game/hidingPlaces';
import { nearestRoadNode } from '../../game/roadRoute';
import { DEFAULT_RIDE_M } from '../aiSystems';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '../components';
import { CityResource } from '../resources';
import type { PoliceControlRoom } from './policeControlRoom';
import { PoliceDriving } from './policeDriving';
import { PoliceState, replan } from './policeState';

/** Bits of ground looked at in each step for dead ends: a count, not a time, so that every run goes alike. */
const LOOKS_PER_STEP = 8;
/** With none found yet a cop makes for the reported place for so long, then sees again, s. */
const WAIT_SEC = 1;
/** A corner of the way into a dead end is reached within this, m. */
const CORNER_M = 5;

/**
 * Looks for a player who hides, where the mission orders it: every so often
 * somebody reports them, roughly, and the nearest free cars search the streets
 * round that place, and look into the dead ends and yards there. Whoever sees
 * them gives chase; after it the search goes on from where they were last seen.
 */
export class PoliceHuntSystem extends System {
  public readonly name = 'PoliceHuntSystem';
  private readonly random = createRng(23);
  /** Where the player is said to be, and seconds until the next report. */
  private readonly tip: Vec3 = { x: 0, y: 0, z: 0 };
  private tipSec = 0;
  /** The ways into dead ends round there that nobody has looked into since the report, and the search for more of them. */
  private deadEnds: { x: number; z: number }[][] = [];
  private finding: ReturnType<typeof findWaysIn> | null = null;
  private wasChasing = false;

  constructor(private readonly state: PoliceState,
    private readonly driving: PoliceDriving,
    private readonly control: PoliceControlRoom,
  ) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { state: s } = this;
    const { cops, hunt } = s.step;
    const chasing = s.chaseCandidates.length > 0;
    // Those on a chase know where the player is, and call whom they need.
    if (!hunt || chasing) {
      for (const id of cops) this.callOff(world, id);
      this.wasChasing = hunt && chasing;
      this.tipSec = 0;
      this.finding = null;
      return;
    }
    const { city } = world.requireResource(CityResource);
    this.tipSec -= ctx.dt;
    if (this.wasChasing || this.tipSec <= 0) this.report(world, city);
    this.wasChasing = false;
    this.findDeadEnds();
    for (const id of cops) {
      const p = world.requireComponent(id, PoliceBrainComponent);
      if (p.hunting) this.search(world, city, id, p, ctx.dt);
    }
  }

  private findDeadEnds(): void {
    for (let i = 0; i < LOOKS_PER_STEP && this.finding; i++) {
      const { done, value: way } = this.finding.next();
      if (done) this.finding = null;
      else if (way) this.deadEnds.push(way);
    }
  }

  private callOff(world: ECSWorld, id: EntityId): void {
    const p = world.requireComponent(id, PoliceBrainComponent);
    if (!p.hunting) return;
    this.control.order(world, id, 'patrol', 'called-off');
    p.lookIn = [];
    p.offRoute = true;
  }

  /** A new report, and the cars that look into it: the nearest free ones. */
  private report(world: ECSWorld, city: CitySim): void {
    const { state: s, tip } = this;
    const { cops, player } = s.step;
    const { cars, tipSec, tipOffM, areaM, deadEnd } = s.tuning.hunt;
    if (this.wasChasing) Object.assign(tip, { x: s.seenX, y: s.seenY, z: s.seenZ });
    else {
      const angle = this.random() * Math.PI * 2;
      const off = Math.sqrt(this.random()) * tipOffM;
      Object.assign(tip, { x: player.position.x + Math.cos(angle) * off, y: player.position.y, z: player.position.z + Math.sin(angle) * off });
    }
    this.tipSec = tipSec;
    this.deadEnds = [];
    this.finding = findWaysIn(city, { x: tip.x, z: tip.z }, areaM, deadEnd);
    this.control.report(world, 'tip', tip);

    const distance = (id: EntityId) => {
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      return Math.hypot(position.x - tip.x, position.z - tip.z);
    };
    const free = cops.filter((id) => {
      const p = world.requireComponent(id, PoliceBrainComponent);
      return world.requireComponent(id, ActiveComponent).active && !p.wrecked && !p.roadblock;
    });
    const sent = new Set(free.sort((a, b) => distance(a) - distance(b)).slice(0, cars));
    for (const id of cops) {
      const p = world.requireComponent(id, PoliceBrainComponent);
      if (!sent.has(id)) {
        this.callOff(world, id);
        continue;
      }
      this.control.order(world, id, 'search', 'tip', tip);
      p.searchTimer = 0;
      p.searchLeg = 0;
      replan(p);
    }
  }

  /** Drives one car to a junction or a dead end near the reported place, then to another. */
  private search(world: ECSWorld, city: CitySim, id: EntityId, p: PoliceBrainComponent, dt: number): void {
    const { state: s } = this;
    const steer = world.requireComponent(id, SteeringComponent);
    if (p.wrecked || !world.requireComponent(id, ActiveComponent).active) {
      this.callOff(world, id);
      steer.stop();
      return;
    }
    const { hunt, search } = s.tuning;
    const kin = world.requireComponent(id, KinematicBodyComponent);
    const { x, z } = kin.body.position;
    p.searchLegSec += dt;
    if (p.lookIn.length > 0 && this.lookInto(p, kin, steer, dt)) return;
    const there = p.lookIn.length === 0 && Math.hypot(p.lastKnownX - x, p.lastKnownZ - z) < search.reachedM;
    if (p.searchLeg === 0 || there || p.searchLegSec > (p.lookIn.length > 0 ? hunt.deadEnd.mostSec : hunt.legSec)) {
      p.lookIn = [];
      p.searchLeg++;
      p.searchLegSec = 0;
      p.replanSec = p.sightCheckSec = 0;
      if (this.random() < hunt.deadEndShare && this.pickDeadEnd(p, x, z)) return;
      const angle = this.random() * Math.PI * 2;
      const off = Math.sqrt(this.random()) * hunt.areaM;
      const node = city.roadGraph.nodes[nearestRoadNode(city.roadGraph, this.tip.x + Math.cos(angle) * off, this.tip.z + Math.sin(angle) * off)];
      p.lastKnownX = node?.x ?? this.tip.x;
      p.lastKnownY = node ? (node.y ?? 0) + DEFAULT_RIDE_M : this.tip.y;
      p.lastKnownZ = node?.z ?? this.tip.z;
    }
    const way = this.driving.chaseWaypoint(city, p, kin, p.lastKnownX, p.lastKnownY, p.lastKnownZ, dt);
    steer.seek(way.x, way.z, Math.min(hunt.speedMs, this.driving.limitMs, this.toMouth(p, x, z)), 3.2, this.driving.grip(kin.vehicle));
  }

  /** How fast it may come up to the mouth of a dead end, braking in time to turn in, m/s. */
  private toMouth(p: PoliceBrainComponent, x: number, z: number): number {
    if (p.lookIn.length === 0) return Infinity;
    const { hunt, bust } = this.state.tuning;
    return Math.sqrt(hunt.deadEnd.speedMs ** 2 + 2 * bust.brakeMs2 * Math.hypot(p.lookIn[0].x - x, p.lookIn[0].z - z));
  }

  /** The nearest dead end nobody has looked into yet; the reported place while there may still be one. */
  private pickDeadEnd(p: PoliceBrainComponent, x: number, z: number): boolean {
    const away = ([mouth]: { x: number; z: number }[]) => Math.hypot(mouth.x - x, mouth.z - z);
    const way = this.deadEnds.reduce<{ x: number; z: number }[] | null>((best, d) => (!best || away(d) < away(best) ? d : best), null);
    if (!way) {
      if (!this.finding) return false;
      Object.assign(p, { lastKnownX: this.tip.x, lastKnownY: this.tip.y, lastKnownZ: this.tip.z });
      p.searchLegSec = this.state.tuning.hunt.legSec - WAIT_SEC;
      return true;
    }
    this.deadEnds.splice(this.deadEnds.indexOf(way), 1);
    // From the last corner it sees the whole of it, so it goes no further in.
    p.lookIn = way.slice(0, -1);
    p.lookInStep = 0;
    [p.lastKnownX, p.lastKnownZ] = [way[0].x, way[0].z];
    p.lastKnownY = DEFAULT_RIDE_M;
    return true;
  }

  /** Once at the mouth of a dead end: in to its last corner, and out again. False while on the way there, and when done. */
  private lookInto(p: PoliceBrainComponent, kin: KinematicBodyComponent, steer: SteeringComponent, dt: number): boolean {
    const { deadEnd } = this.state.tuning.hunt;
    const { x, z } = kin.body.position;
    const way = p.lookIn;
    const inside = way.length - 1;
    // Counted on from the last corner, the steps lead back to the mouth.
    const at = way[p.lookInStep <= inside ? p.lookInStep : 2 * inside - p.lookInStep];
    const near = Math.hypot(at.x - x, at.z - z) < CORNER_M;
    if (p.lookInStep === 0 && !near) return false;
    if (near) p.lookInStep++;
    if (p.lookInStep > 2 * inside || p.searchLegSec > deadEnd.mostSec + dt) {
      p.lookIn = [];
      p.searchLegSec = Infinity;
      return false;
    }
    const to = way[p.lookInStep <= inside ? p.lookInStep : 2 * inside - p.lookInStep];
    steer.seek(to.x, to.z, deadEnd.speedMs, 3.2, this.driving.grip(kin.vehicle));
    return true;
  }
}
