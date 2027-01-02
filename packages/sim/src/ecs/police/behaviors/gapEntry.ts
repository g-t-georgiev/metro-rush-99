import type { ECSWorld, EntityId } from '@metro/shared';
import { flatLength, type Vec3 } from '../../../engine/math';
import type { CitySim } from '../../../game/citySim';
import { wrongWayCost } from '../../../game/drivingRules';
import { planRoadRoute } from '../../../game/roadRoute';
import { findWaysTo, type WayIn } from '../../../game/waysIn';
import { DEFAULT_RIDE_M } from '../../aiSystems';
import { ActiveComponent, type KinematicBodyComponent, PoliceBrainComponent, type SteeringComponent } from '../../components';
import { freeBehind } from '../../traffic/wayPast';
import { footprint } from '../patrolPass';
import { CityResource } from '../../resources';
import type { PoliceDriving } from '../policeDriving';
import type { PoliceState } from '../policeState';
import type { CopTurn, PoliceBehavior } from './behavior';

/** The player has moved on from where the ways were looked for, m. */
const MOVED_M = 2.5;
/** A corner of the way in is reached within this, m. */
const CORNER_M = 3;
/** Who backs off does so for this long at a time, s, as long as there is this much room behind it, m. */
const GO_ON_SEC = 0.25;
const ROOM_M = 1;
/** It lets the car roll out this far short of its place, m. */
const BACK_THERE_M = 1.5;

/**
 * Cops round a player who stands off the street with no straight way to them,
 * in a gap or a yard: one drives in round the corners, the others wait at the
 * ends of it, clear of the mouths, and do not press against the walls.
 */
export class GapEntry implements PoliceBehavior {
  public readonly name = 'gap-entry';
  /** Who waits at an end of it goes on waiting, even with a clear line to the player: this comes before pulling up to them. */
  public readonly waiting: PoliceBehavior = { name: 'gap-wait', drive: (cop) => cop.brain.gapPart === 'wait' && this.goIn(cop) };
  private ways: readonly WayIn[] = [];
  private finding: ReturnType<typeof findWaysTo> | null = null;
  /** Where the player stood when they were looked for, and whether that holds. */
  private readonly place = { x: 0, y: 0, z: 0 };
  private known = false;

  constructor(private readonly state: PoliceState, private readonly driving: PoliceDriving) {}

  /** Once a step: a player who drives is in no gap. */
  public begin(world: ECSWorld): void {
    const { step, playerStands } = this.state;
    if (!this.known) return;
    if (playerStands && step.felt) {
      const { x, z } = step.player.position;
      // One who rolls on a little: everybody keeps their place while the ways are looked for again.
      if (!this.finding && flatLength(x - this.place.x, z - this.place.z) > MOVED_M) this.start(world.requireResource(CityResource).city);
      this.look();
      return;
    }
    this.known = false;
    this.finding = null;
    this.ways = [];
    for (const id of step.cops) world.requireComponent(id, PoliceBrainComponent).gapPart = 'none';
  }

  public drive(cop: CopTurn): boolean {
    return !cop.straight && this.goIn(cop);
  }

  /** Drives a cop near such a player. False when it is to go on as usual. */
  private goIn({ world, city, id, brain: p, kin, steer, toPlayerM: distM, cornerAccel, dt }: CopTurn): boolean {
    const { state: s } = this;
    const { gap } = s.tuning;
    // The way round to the other end may lead further off.
    if (!s.playerStands || !s.step.felt || (distM > gap.fromM && p.gapPart !== 'wait')) return false;
    if (!city.groundHeightAt) return false; // bare test cities have no ground
    if (!this.known) this.start(city);
    if (this.ways.length === 0) return false;
    if (p.gapPart === 'none') this.assign(world, city, id, p, kin);
    const way = this.ways[Math.min(p.gapWay, this.ways.length - 1)];
    const { x, z } = kin.body.position;
    const [mouth] = way;
    const toMouthM = flatLength(mouth.x - x, mouth.z - z);
    const placeM = gap.waitM + p.gapPlace * gap.queueM;
    if (p.gapPart === 'wait') {
      // One that backed rolls on a little past its place: no reason to drive up again.
      if (toMouthM <= placeM + (p.gapBacks ? gap.queueM : 0)) {
        steer.stop();
        if (toMouthM < placeM - gap.backM && this.isMouthShut(world, p.gapWay, mouth)) p.gapBacks = true;
        if (p.gapBacks && toMouthM < placeM - BACK_THERE_M) this.backOff(id, kin, steer, mouth, placeM);
        else if (p.gapBacks) kin.reverseSec = 0;
        return true;
      }
      p.gapBacks = false;
    } else {
      if (p.gapStep < way.length && flatLength(way[p.gapStep].x - x, way[p.gapStep].z - z) < CORNER_M) p.gapStep++;
      if (p.gapStep > 0) {
        const to = way[Math.min(p.gapStep, way.length - 1)];
        // Up to the player, not into them.
        const { pullUpM, brakeMs2 } = s.tuning.bust;
        if (distM <= pullUpM) steer.stop();
        else steer.seek(to.x, to.z, Math.min(gap.speedMs, 1 + Math.sqrt(2 * brakeMs2 * (distM - pullUpM))), 3.2, cornerAccel);
        return true;
      }
    }
    const on = this.driving.chaseWaypoint(city, p, kin, mouth.x, this.place.y + DEFAULT_RIDE_M, mouth.z, dt, s.rules.chase);
    // Who waits stands by the time it is at its place, or it would roll on into the mouth.
    const { brakeMs2, creepMs } = s.tuning.bust;
    const slowMs = p.gapPart === 'wait' ? creepMs + Math.sqrt(2 * brakeMs2 * (toMouthM - placeM)) : Math.sqrt(gap.speedMs ** 2 + 2 * brakeMs2 * toMouthM);
    steer.seek(on.x, on.z, Math.min(slowMs, this.driving.limitMs), 3.2, cornerAccel);
    if (p.gapPart === 'wait') steer.contact = 'avoid';
    return true;
  }

  /** Whether one of those who wait at an end stands in its mouth, because somebody ran into it. */
  private isMouthShut(world: ECSWorld, way: number, mouth: WayIn[number]): boolean {
    const { step: { cops }, obstacleOf, tuning: { gap } } = this.state;
    return cops.some((id) => {
      const p = world.requireComponent(id, PoliceBrainComponent);
      const car = obstacleOf.get(id);
      return car !== undefined && p.gapPart === 'wait' && p.gapWay === way && flatLength(car.x - mouth.x, car.z - mouth.z) < gap.waitM - gap.backM;
    });
  }

  /** Backs one off to its place, tail first, as far as there is room: so the last of a queue goes first. */
  private backOff(id: EntityId, kin: KinematicBodyComponent, steer: SteeringComponent, mouth: WayIn[number], placeM: number): void {
    const self = this.state.obstacleOf.get(id);
    if (!self) return;
    const { gap } = this.state.tuning;
    const me = footprint(self);
    const to = { x: me.x + Math.sin(me.headingRad) * placeM, z: me.z + Math.cos(me.headingRad) * placeM };
    // Out to where it came from, also from just past the mouth; one that stands the other way round would back into the gap.
    const leadsOut = flatLength(to.x - mouth.x, to.z - mouth.z) > placeM - gap.backM;
    if (!leadsOut || !freeBehind(me, ROOM_M, this.state.obstacles.filter((o) => o !== self).map(footprint))) {
      kin.reverseSec = 0;
      return;
    }
    steer.seek(to.x, to.z, gap.backMs, steer.turnRate);
    steer.tailFirst = true;
    kin.reverseMs = gap.backMs;
    kin.reverseSec = Math.max(kin.reverseSec, GO_ON_SEC);
  }

  private start(city: CitySim): void {
    const { player } = this.state.step;
    Object.assign(this.place, { x: player.position.x, y: player.position.y - DEFAULT_RIDE_M, z: player.position.z });
    this.known = true;
    this.finding = findWaysTo(city, { ...this.place }, this.state.tuning.gap);
  }

  /** A few bits of ground a step: a count, not a time, so that every run goes alike. */
  private look(): void {
    for (let i = 0; i < this.state.tuning.gap.looksPerStep && this.finding; i++) {
      const { done, value } = this.finding.next();
      if (!done) continue;
      this.finding = null;
      // One who stands on a street is in no gap.
      const ways = value ?? [];
      this.ways = ways.some((way) => way.length < 2) ? [] : ways;
    }
  }

  /** How far it is by road from a cop to a mouth, m. */
  private roadM({ roadGraph }: CitySim, at: Readonly<Vec3>, mouth: WayIn[number]): number {
    let m = 0;
    let from: { x: number; z: number } = at;
    for (const to of planRoadRoute(roadGraph, at.x, at.z, mouth.x, mouth.z, wrongWayCost(this.state.rules.chase), { from: at.y - DEFAULT_RIDE_M, to: this.place.y, toTheirLevel: true })) {
      m += flatLength(to.x - from.x, to.z - from.z);
      from = to;
    }
    return m;
  }

  /** The first to ask drives in by the way whose mouth is nearest; each of the others takes the end where the fewest wait. */
  private assign(world: ECSWorld, city: CitySim, id: EntityId, p: PoliceBrainComponent, { body: { position: at } }: Readonly<KinematicBodyComponent>): void {
    const waiting = this.ways.map(() => 0);
    let somebodyIn = false;
    for (const other of this.state.step.cops) {
      const o = world.requireComponent(other, PoliceBrainComponent);
      if (other === id || !o.chasing || o.wrecked || !world.requireComponent(other, ActiveComponent).active) continue;
      if (o.gapPart === 'enter') somebodyIn = true;
      else if (o.gapPart === 'wait') waiting[Math.min(o.gapWay, waiting.length - 1)]++;
    }
    const order = this.ways.map((way, i) => ({ i, off: this.roadM(city, at, way[0]) }));
    // An end that is a long way round by road is left alone, unless they are all like that.
    const tooFar = ({ off }: { off: number }) => (off > this.state.tuning.gap.wayRoundM ? 1 : 0);
    order.sort((a, b) => tooFar(a) - tooFar(b) || (somebodyIn ? waiting[a.i] - waiting[b.i] : 0) || a.off - b.off);
    p.gapPart = somebodyIn ? 'wait' : 'enter';
    p.gapWay = order[0].i;
    p.gapPlace = waiting[p.gapWay];
    p.gapStep = 0;
    p.gapBacks = false;
    p.replanSec = p.sightCheckSec = 0;
  }
}
