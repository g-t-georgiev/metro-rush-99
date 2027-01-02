/**
 * Drives an escape from the police, or a chase in free roam, without a picture and prints how the cops
 * drove: how often they ran into cars, posts and walls for each kilometer, how
 * long they stood, how long they kept the chase up, how much of it the player
 * was unseen, when they got away, how often one went to cut the player off and what came of it, and what the police cost a step. To compare
 * two ways of driving, run both with the same seeds: one drive by itself says
 * little.
 *
 *   bun scripts/policeDrive.ts [level] [easy|normal|hard] [seed] [seconds] [numbers] [escape|roam]
 *
 * Numbers are others to try in `ways` of the police tuning, as JSON: '{"roomM": 0.6}', or in any section of it by its name:
 * '{"intercept": {"cars": [0]}}'.
 */
import { createRng } from '@metro/content';
import type { EntityId } from '@metro/shared';
import { collectObstacles } from '@metro/sim/ecs/aiSystems';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '@metro/sim/ecs/components';
import { carsTouch } from '@metro/sim/ecs/traffic/wayPast';
import { isInCarsWay } from '@metro/sim/engine/posts';
import type { DifficultyTier } from '@metro/sim/game/missions';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import type { CarFootprint, TrafficObstacle } from '@metro/sim/game/trafficRules';
import { planRoadRoute, type RoutePoint } from '@metro/sim/game/roadRoute';
import { AiLookAhead, backOutInputs, driveToward, vehicleHeading } from '@metro/sim/sim/aiDriver';
import { Simulation } from '@metro/sim/sim/Simulation';
import { RoadWanderer } from './mp/autopilot';

const DT = 1 / 60;
/** Losing this much speed in one step is a hit, m/s; slower than `STANDS_MS` it stands. */
const HIT_MS = 2.5;
const STANDS_MS = 2;
/** Two cars that come together faster than this crash, m/s; slower, they touch. */
const CRASH_MS = 3;
/** Nearer than this is touching, m. */
const TOUCH_M = 0.1;
/** A player who got no further than this in that time is pinned and starts again. */
const PINNED_M = 25;
const PINNED_SEC = 6;
/** How far off the places are that the player drives to, m. */
const GOAL_M = [150, 600];

const box = (o: Readonly<TrafficObstacle>): CarFootprint => ({ x: o.x, y: o.y ?? 0, z: o.z, headingRad: o.headingRad, halfWidth: o.halfWidth ?? 1, halfLength: o.halfLength ?? 2.2 });

/** How fast two cars move against each other, m/s. */
function closingMs(a: Readonly<TrafficObstacle>, b: Readonly<TrafficObstacle>): number {
  const [aMs, bMs] = [a.speedMs ?? 0, b.speedMs ?? 0];
  return Math.hypot(Math.sin(a.headingRad) * aMs - Math.sin(b.headingRad) * bMs, Math.cos(a.headingRad) * aMs - Math.cos(b.headingRad) * bMs);
}

/** How near the player passes a cop who stands in their way, m. */
const PASSES_M = 15;

/** Counts the cops who go to cut the player off: how many were sent, got there in time, had the player come by, and were run into there. */
class Interceptions {
  public readonly count = { sent: 0, there: 0, passed: 0, hit: 0 };
  private readonly now = new Map<EntityId, { node: number; there: boolean; passed: boolean; hit: boolean }>();

  public look(id: EntityId, { cutNode, cutSec }: Readonly<PoliceBrainComponent>, cop: Readonly<CarFootprint>, player: Readonly<CarFootprint>): void {
    let it = this.now.get(id);
    if (cutNode < 0) {
      this.now.delete(id);
      return;
    }
    if (it?.node !== cutNode) {
      this.now.set(id, (it = { node: cutNode, there: false, passed: false, hit: false }));
      this.count.sent++;
    }
    if (cutSec <= 0) return;
    if (!it.there) this.count.there++;
    it.there = true;
    if (!it.passed && Math.hypot(cop.x - player.x, cop.z - player.z) < PASSES_M) {
      it.passed = true;
      this.count.passed++;
    }
    if (!it.hit && carsTouch(cop, player, TOUCH_M)) {
      it.hit = true;
      this.count.hit++;
    }
  }
}

/** Counts what chasing cops run into, from where they are and how they slow down alone: it changes nothing. */
class CopDriving {
  public readonly cuts = new Interceptions();
  /** How often one was stuck and its part went to another. */
  public handOvers = 0;
  private readonly out = new Set<EntityId>();
  public readonly hits = { cop: 0, car: 0, touch: 0, post: 0, wall: 0, player: 0 };
  public km = 0;
  public copSteps = 0;
  /** Steps in which a cop far behind had more from its car. */
  public helped = 0;
  public standing = 0;
  public chased = 0;
  public unseen = 0;
  /** When the last cop gave up, s into the drive. */
  public readonly gotAwayAtSec: number[] = [];
  private wasChased = false;
  private steps = 0;
  private readonly wasMs = new Map<EntityId, number>();
  /** Who touches another car just now, so that one bump counts once. */
  private readonly touching = new Set<EntityId>();
  private readonly obstacles: TrafficObstacle[] = [];
  private readonly obstacleOf = new Map<number, TrafficObstacle>();
  private readonly pool: TrafficObstacle[] = [];

  /** The event begins anew: whoever was after the player till then did not lose them. */
  public startAgain(): void {
    this.wasChased = false;
  }

  public count({ ecs, city, vehicle }: Simulation): void {
    collectObstacles(ecs, this.obstacles, this.obstacleOf, this.pool);
    const cops = new Set(ecs.query(PoliceBrainComponent).map((id) => this.obstacleOf.get(id)));
    const player: CarFootprint = { x: vehicle.position.x, y: vehicle.position.y, z: vehicle.position.z, headingRad: vehicleHeading(vehicle), halfWidth: vehicle.config.halfWidth, halfLength: vehicle.config.halfLength };
    let [chasing, seen] = [false, false];
    for (const id of ecs.query(PoliceBrainComponent, KinematicBodyComponent)) {
      const p = ecs.requireComponent(id, PoliceBrainComponent);
      const own = this.obstacleOf.get(id);
      if (!p.chasing || p.wrecked || p.roadblock || !own || !ecs.requireComponent(id, ActiveComponent).active) {
        this.wasMs.delete(id);
        continue;
      }
      chasing = true;
      seen ||= p.seesPlayer;
      const ms = own.speedMs ?? 0;
      const lostMs = (this.wasMs.get(id) ?? ms) - ms;
      this.wasMs.set(id, ms);
      this.copSteps++;
      this.km += (ms * DT) / 1000;
      if (ms < STANDS_MS && !p.holding) this.standing++;
      if (ecs.requireComponent(id, SteeringComponent).engineBoost > 1) this.helped++;
      const me = box(own);
      const nearPlayer = carsTouch(me, player, 0.4);
      this.cuts.look(id, p, me, player);
      if (p.outSec > 0 && !this.out.has(id)) this.handOvers++;
      if (p.outSec > 0) this.out.add(id);
      else this.out.delete(id);
      const other = this.obstacles.find((o) => o !== own && Math.abs(o.x - me.x) < 14 && Math.abs(o.z - me.z) < 14 && carsTouch(me, box(o), TOUCH_M));
      if (other && !this.touching.has(id)) this.hits[closingMs(own, other) < CRASH_MS ? 'touch' : cops.has(other) ? 'cop' : 'car']++;
      if (other) this.touching.add(id);
      else this.touching.delete(id);
      if (lostMs < HIT_MS || other) continue;
      if (nearPlayer) this.hits.player++;
      else if (city.spatialGrid.postsNear(me.x, me.z, 4).some((post) => isInCarsWay(post, me.y) && carsTouch(me, { ...post, y: me.y }, 0.6))) this.hits.post++;
      else this.hits.wall++;
    }
    this.steps++;
    if (this.wasChased && !chasing) this.gotAwayAtSec.push(Math.round(this.steps * DT));
    this.wasChased = chasing;
    if (!chasing) return;
    this.chased++;
    if (!seen) this.unseen++;
  }
}

const [levelId = 'midtown', tier = 'normal', seed = '1', seconds = '60', numbers = '{}', scene = 'escape'] = process.argv.slice(2);
const level = getLevel(levelId);
const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
const { vehicle, police } = sim;
sim.setDifficulty(tier as DifficultyTier);
for (const [key, value] of Object.entries(JSON.parse(numbers) as Record<string, unknown>)) Object.assign(key in police.tuning.ways ? police.tuning.ways : police.tuning[key as 'ways'], key in police.tuning.ways ? { [key]: value } : value);
const event = level.missions.find((m) => m.kind === 'escape');
if (!event) throw new Error(`No escape in ${levelId}.`);
/** Starts the event anew; free roam just goes on. */
function begin(): void {
  if (scene === 'roam') sim.leaveEvent();
  else sim.startMission(event!.id);
}
begin();
police.density = 1;

const costs: number[] = [];
const update = police.update.bind(police);
police.update = (world, ctx) => {
  const from = performance.now();
  update(world, ctx);
  costs.push(performance.now() - from);
};

const random = createRng(Number(seed));
const junctions = sim.city.roadGraph.nodes.filter((n) => n.neighbors.length > 0);
/**
 * Where the player drives next: a junction not far off, so that every seed soon goes its own way, and one whose way
 * begins ahead of them, as the cops of an escape stand behind the start.
 */
function nextGoal(): RoutePoint {
  const { x, z } = vehicle.position;
  const heading = vehicleHeading(vehicle);
  let goal: RoutePoint = { x, z };
  for (let i = 0; i < 60; i++) {
    const to = junctions[Math.floor(random() * junctions.length)];
    const farM = Math.hypot(to.x - x, to.z - z);
    if (farM < GOAL_M[0] || farM > GOAL_M[1]) continue;
    goal = { x: to.x, z: to.z };
    const first = planRoadRoute(sim.city.roadGraph, x, z, to.x, to.z).find((p) => Math.hypot(p.x - x, p.z - z) > 15);
    if (first && -Math.sin(heading) * (first.x - x) - Math.cos(heading) * (first.z - z) > 0) break;
  }
  return goal;
}

const counted = new CopDriving();
let wander = new RoadWanderer(sim.city.roadGraph, random);
let goal = nextGoal();
const eyes = new AiLookAhead();
const inputs = { throttle: 0, brake: 0, steer: 0, handbrake: false };
let backSec = 0;
/** Where the player was when last looked at, how far they drove, and how often they were pinned and started again. */
const was = { x: vehicle.position.x, z: vehicle.position.z };
let [playerKm, pinned, playerStood] = [0, 0, 0];
for (let i = 0; i < Number(seconds) * 60; i++) {
  const { position } = vehicle;
  const heading = vehicleHeading(vehicle);
  const [fwdX, fwdZ] = [-Math.sin(heading), -Math.cos(heading)];
  sim.setBubbleView({ camX: position.x - fwdX * 6, camZ: position.z - fwdZ * 6, fwdX, fwdZ, cosHalfFov: Math.cos(0.9), fogRangeM: 520 }, 'noon', 1);
  if (Math.hypot(goal.x - position.x, goal.z - position.z) < 40) goal = nextGoal();
  const { waypoint, after, stuck } = wander.update(position.x, position.z, fwdX, fwdZ, vehicle.grindsOnWall ? 0 : vehicle.forwardSpeedMs, DT, goal);
  if (stuck) {
    backSec = 1.6;
    goal = nextGoal();
  }
  if (backSec > 0) {
    backSec -= DT;
    backOutInputs(vehicle, waypoint.x, waypoint.z, inputs);
  } else {
    driveToward(vehicle, { x: waypoint.x, z: waypoint.z, speed: 34, next: after, cornerAccel: 7 }, inputs);
    eyes.apply(vehicle, sim.city.spatialGrid, waypoint.x, waypoint.z, inputs);
  }
  if (scene !== 'roam' && !sim.missions.eventRunning) {
    begin();
    counted.startAgain();
  }
  if (vehicle.health < 40) vehicle.repairAll();
  sim.setPlayerInput({ ...inputs });
  sim.step(DT);
  counted.count(sim);
  playerKm += (Math.abs(vehicle.forwardSpeedMs) * DT) / 1000;
  if (Math.abs(vehicle.forwardSpeedMs) < STANDS_MS) playerStood++;
  if (i % (PINNED_SEC * 60) !== PINNED_SEC * 60 - 1) continue;
  if (Math.hypot(vehicle.position.x - was.x, vehicle.position.z - was.z) < PINNED_M) {
    // Held by cops, a drive only says how they push.
    pinned++;
    begin();
    counted.startAgain();
    wander = new RoadWanderer(sim.city.roadGraph, random);
    goal = nextGoal();
    backSec = 0;
  }
  Object.assign(was, { x: vehicle.position.x, z: vehicle.position.z });
}

costs.sort((a, b) => a - b);
const { hits, km, copSteps, standing, chased, unseen, helped } = counted;
const perKm = (n: number): number => Number((n / Math.max(0.001, km)).toFixed(2));
const percent = (n: number, of: number): number => Number(((100 * n) / Math.max(1, of)).toFixed(1));
console.log(JSON.stringify({
  level: levelId, scene, tier, seed: Number(seed), numbers,
  hitsPerKm: Object.fromEntries(Object.entries(hits).map(([what, n]) => [what, perKm(n)])),
  standingPct: percent(standing, copSteps), helpedPct: percent(helped, copSteps), unseenPct: percent(unseen, chased), copKm: Number(km.toFixed(1)), copMs: Number(((km * 1000) / Math.max(DT, copSteps * DT)).toFixed(1)),
  chasedSec: Math.round(chased * DT), gotAwayAtSec: counted.gotAwayAtSec, cutOff: counted.cuts.count, handOvers: counted.handOvers,
  playerKm: Number(playerKm.toFixed(2)), playerStandingPct: percent(playerStood, Number(seconds) * 60), pinned,
  policeMs: { average: Number((costs.reduce((a, b) => a + b, 0) / costs.length).toFixed(3)), worst1Pct: Number(costs[Math.floor(costs.length * 0.99)].toFixed(3)) },
}));
