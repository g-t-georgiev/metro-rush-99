import type { ECSWorld, EntityId } from '@metro/shared';
import { createRng } from '@metro/content';
import { flatLength } from '../engine/math';
import type { CityRoadGraph } from '../game/cityBake';
import type { CitySim } from '../game/citySim';
import { RACER_TUNING } from '../game/content/racerTuning';
import { pickStreetFinish } from '../game/streetFinish';
import { ActiveComponent, KinematicBodyComponent, RoamerBrainComponent } from './components';
import type { RouteDriver, RouteKeeper } from './routeKeeper';

const { among: AMONG, duel: DUEL } = RACER_TUNING;
/** Cars this far above or below each other are on different roads, m. */
const LEVEL_M = 4;

type Place = Readonly<{ x: number; z: number }>;

interface Racer {
  id: EntityId;
  brain: RoamerBrainComponent;
  kin: KinematicBodyComponent;
}

/** Who is asked to join in, and who can so far. */
interface Asked {
  goal: CityRoadGraph['nodes'][number];
  left: Racer[];
  joined: { racer: Racer; way: RouteDriver }[];
}

/** A race that street racers have among themselves. */
export interface StreetRace {
  /** `gather`: those in front wait for the others, all of them rolling. */
  phase: 'gather' | 'race';
  goalId: number;
  /** In this phase for so long, s. */
  sec: number;
  /** Since the first was there, s; null before that. */
  wonSec: number | null;
  /** Who still drives in it. */
  racers: EntityId[];
}

/**
 * Now and then two or three street racers near the player and near each other
 * pick a place in the city, close up on the way there and race to it. While
 * they do (`RoamerBrainComponent.race`), nobody can challenge them. One race
 * at a time, and always some racers left over for the player.
 */
export class StreetRaces {
  private race: StreetRace | null = null;
  private asked: Asked | null = null;
  private readonly random = createRng(41);
  private nextSec = this.between(AMONG.everySec);

  constructor(private readonly ways: RouteKeeper) {}

  public get current(): Readonly<StreetRace> | null {
    return this.race;
  }

  /** One step; `allowed` is false where racers have no business racing each other, which ends a race under way. */
  public update(world: ECSWorld, city: CitySim, player: Place, allowed: boolean, dt: number): void {
    if (!allowed) return this.stop(world);
    if (this.race) return this.run(world, city, this.race, dt);
    if (this.asked) return this.answer(city, this.asked, player);
    this.nextSec -= dt;
    if (this.nextSec > 0) return;
    this.nextSec = AMONG.tryAgainSec;
    this.ask(world, city, player);
  }

  /** Everybody drives on as before. */
  public stop(world: ECSWorld): void {
    this.asked = null;
    if (!this.race) return;
    for (const id of this.race.racers) {
      const brain = world.getComponent(id, RoamerBrainComponent);
      if (brain) brain.race = null;
    }
    this.race = null;
    this.nextSec = this.between(AMONG.everySec);
  }

  /** The one nearest to the player asks those near it, for a race that leads past the player if it can. */
  private ask(world: ECSWorld, city: CitySim, player: Place): void {
    const all = world.query(RoamerBrainComponent, KinematicBodyComponent, ActiveComponent).filter((id) => world.requireComponent(id, ActiveComponent).active);
    const most = Math.min(this.random() < AMONG.thirdShare ? 3 : 2, all.length - AMONG.leaveFree);
    if (most < 2) return;
    const [nearest, ...rest] = all.map((id) => this.racer(world, id)).sort((a, b) => apart(a.kin.body.position, player) - apart(b.kin.body.position, player));
    // The player may just be looking at an offer to race the nearest one.
    const free = (apart(nearest.kin.body.position, player) < DUEL.offerM ? rest : [nearest, ...rest]).filter((r) => isFree(r, player));
    const caller = free.find((a) => free.some((b) => areNear(a, b)));
    if (!caller) return;
    const { position, headingRad } = caller.kin.body;
    const far = Math.max(1, apart(position, player));
    const [lo, hi] = AMONG.wayM;
    const goal = pickStreetFinish(city.roadGraph, city.halfExtent, position.x, position.z, (player.x - position.x) / far - Math.sin(headingRad), (player.z - position.z) / far - Math.cos(headingRad), { nearShare: 1, nearM: [lo, lo], farShare: 1, farM: [hi, hi] });
    if (!goal) return;
    const others = free.filter((b) => areNear(caller, b)).sort((a, b) => apart(a.kin.body.position, position) - apart(b.kin.body.position, position));
    this.asked = { goal, left: [caller, ...others.slice(0, most - 1)], joined: [] };
  }

  /** Works out the way of one of those asked, so that no step takes long; with the last one they are off. */
  private answer(city: CitySim, asked: Asked, player: Place): void {
    const { goal, left, joined } = asked;
    const racer = left.shift()!;
    const way: RouteDriver = { route: [], routeIndex: 0, offWaySec: 0, wedgeX: 0, wedgeZ: 0, wedges: 0, backing: false };
    this.ways.plan(city, racer.kin.body, way, goal);
    const [caller] = joined;
    if (!caller || meetSoon(caller.racer.kin.body.position, caller.way, racer.kin.body.position, way)) joined.push({ racer, way });
    if (left.length > 0) return;
    this.asked = null;
    if (joined.length < 2 || !joined.every((j) => isFree(j.racer, player))) return;
    for (const { racer: { brain }, way: { route, routeIndex } } of joined) {
      Object.assign(brain, { route, routeIndex, offWaySec: 0, destNodeId: goal.id, currentLateralOffsetM: 0, race: 'gather' });
    }
    this.race = { phase: 'gather', goalId: goal.id, sec: 0, wonSec: null, racers: joined.map((j) => j.racer.id) };
  }

  private run(world: ECSWorld, city: CitySim, race: StreetRace, dt: number): void {
    race.sec += dt;
    if (race.wonSec !== null) race.wonSec += dt;
    const goal = city.roadGraph.nodes[race.goalId];
    const racers = race.racers.map((id) => this.racer(world, id));
    // Time was turned back, to when they may not have raced yet.
    if (racers.some(({ brain }) => brain.race !== null && brain.route.length === 0)) return this.stop(world);
    for (const { id, brain, kin } of racers) {
      const there = goal !== undefined && apart(kin.body.position, goal) < DUEL.finishM;
      if (there && race.phase === 'race') race.wonSec ??= 0;
      // Out of the player's world, hopelessly stuck, or there: it goes its own way again.
      if (there || !goal || !world.requireComponent(id, ActiveComponent).active || brain.race === null || brain.wedges > 2) brain.race = null;
    }
    const still = racers.filter(({ brain }) => brain.race !== null);
    race.racers = still.map(({ id }) => id);
    const { phase, sec, wonSec } = race;
    const over = phase === 'gather' ? race.racers.length < 2 || sec > AMONG.gather.mostSec : race.racers.length === 0 || (race.racers.length < 2 && wonSec === null) || sec > AMONG.mostSec || (wonSec ?? 0) > AMONG.afterFirstSec;
    if (over) return this.stop(world);
    if (phase === 'gather') this.gather(still, race);
  }

  /** Whoever is ahead of the last one eases off; once they are together they all go. */
  private gather(racers: readonly Racer[], race: StreetRace): void {
    const left = racers.map(({ brain, kin }) => roadLeft(kin.body.position, brain, race.goalId));
    const { togetherM } = AMONG.gather;
    const last = Math.max(...left);
    const together = last - Math.min(...left) < togetherM && racers.every((a) => racers.every((b) => apart(a.kin.body.position, b.kin.body.position) < togetherM));
    racers.forEach(({ brain }, i) => (brain.race = together ? 'race' : last - left[i] > togetherM / 2 ? 'wait' : 'gather'));
    if (together) Object.assign(race, { phase: 'race', sec: 0 });
  }

  private racer(world: ECSWorld, id: EntityId): Racer {
    return { id, brain: world.requireComponent(id, RoamerBrainComponent), kin: world.requireComponent(id, KinematicBodyComponent) };
  }

  private between([lo, hi]: readonly [number, number]): number {
    return lo + (hi - lo) * this.random();
  }
}

/** Drives round with nothing else to do, near the player. */
const isFree = ({ brain, kin }: Racer, player: Place): boolean => brain.assetReady && !brain.race && !brain.challenged && brain.wedges === 0 && apart(kin.body.position, player) < AMONG.seenM;

const areNear = (a: Racer, b: Racer): boolean =>
  a !== b && apart(a.kin.body.position, b.kin.body.position) < AMONG.nearM && Math.abs(a.kin.body.position.y - b.kin.body.position.y) < LEVEL_M;

const apart = (a: Place, b: Place): number => flatLength(a.x - b.x, a.z - b.z);

/** How far it still is by its road to the junction `toId`, or to the end of it, m. */
function roadLeft(at: Place, { route, routeIndex }: Readonly<Pick<RouteDriver, 'route' | 'routeIndex'>>, toId: number): number {
  let sum = 0;
  let last = at;
  for (let i = routeIndex; i < route.length; i++) {
    sum += apart(last, route[i]);
    last = route[i];
    if (route[i].node === toId) break;
  }
  return sum;
}

/** Whether two ways to the same place soon become one, for both of them. */
function meetSoon(a: Place, wayA: RouteDriver, b: Place, wayB: RouteDriver): boolean {
  const onRoad = ({ route, routeIndex }: RouteDriver): string => `${route[routeIndex - 1]?.node} ${route[routeIndex]?.node}`;
  if (wayA.routeIndex > 0 && onRoad(wayA) === onRoad(wayB)) return true;
  const nodes = new Set(wayB.route.slice(wayB.routeIndex).map((p) => p.node));
  const first = wayA.route.slice(wayA.routeIndex).find((p) => p.node !== undefined && nodes.has(p.node));
  if (first?.node === undefined) return false;
  return Math.max(roadLeft(a, wayA, first.node), roadLeft(b, wayB, first.node)) < AMONG.gather.joinM;
}
