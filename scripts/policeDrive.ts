/**
 * Drives an escape from the police without a picture and prints how the cops
 * drove: how often they ran into cars, posts and walls for each kilometer, how
 * long they stood, how long the player was unseen, and what the police cost a
 * step. To compare two ways of driving, run both with the same seeds: one
 * drive by itself says little.
 *
 *   bun scripts/policeDrive.ts [level] [easy|normal|hard] [seed] [seconds] [judges|chooser] [numbers]
 *
 * `judges` or `chooser` is `ways.use` of the police tuning; left out, it is as in the file. Numbers are others
 * to try in `ways`, as JSON: '{"roomM": 0.6}'.
 */
import { createRng } from '@metro/content';
import type { EntityId } from '@metro/shared';
import { collectObstacles } from '@metro/sim/ecs/aiSystems';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { carsTouch } from '@metro/sim/ecs/traffic/wayPast';
import { isInCarsWay } from '@metro/sim/engine/posts';
import type { DifficultyTier } from '@metro/sim/game/missions';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import type { CarFootprint, TrafficObstacle } from '@metro/sim/game/trafficRules';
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

const box = (o: Readonly<TrafficObstacle>): CarFootprint => ({ x: o.x, y: o.y ?? 0, z: o.z, headingRad: o.headingRad, halfWidth: o.halfWidth ?? 1, halfLength: o.halfLength ?? 2.2 });

/** How fast two cars move against each other, m/s. */
function closingMs(a: Readonly<TrafficObstacle>, b: Readonly<TrafficObstacle>): number {
  const [aMs, bMs] = [a.speedMs ?? 0, b.speedMs ?? 0];
  return Math.hypot(Math.sin(a.headingRad) * aMs - Math.sin(b.headingRad) * bMs, Math.cos(a.headingRad) * aMs - Math.cos(b.headingRad) * bMs);
}

/** Counts what chasing cops run into, from where they are and how they slow down alone: it changes nothing. */
class CopDriving {
  public readonly hits = { cop: 0, car: 0, touch: 0, post: 0, wall: 0, player: 0 };
  public km = 0;
  public copSteps = 0;
  public standing = 0;
  public chased = 0;
  public unseen = 0;
  private readonly wasMs = new Map<EntityId, number>();
  /** Who touches another car just now, so that one bump counts once. */
  private readonly touching = new Set<EntityId>();
  private readonly obstacles: TrafficObstacle[] = [];
  private readonly obstacleOf = new Map<number, TrafficObstacle>();
  private readonly pool: TrafficObstacle[] = [];

  public count({ ecs, city, vehicle }: Simulation): void {
    collectObstacles(ecs, this.obstacles, this.obstacleOf, this.pool);
    const cops = new Set(ecs.query(PoliceBrainComponent).map((id) => this.obstacleOf.get(id)));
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
      const me = box(own);
      const nearPlayer = carsTouch(me, { x: vehicle.position.x, y: vehicle.position.y, z: vehicle.position.z, headingRad: vehicleHeading(vehicle), halfWidth: vehicle.config.halfWidth, halfLength: vehicle.config.halfLength }, 0.4);
      const other = this.obstacles.find((o) => o !== own && Math.abs(o.x - me.x) < 14 && Math.abs(o.z - me.z) < 14 && carsTouch(me, box(o), TOUCH_M));
      if (other && !this.touching.has(id)) this.hits[closingMs(own, other) < CRASH_MS ? 'touch' : cops.has(other) ? 'cop' : 'car']++;
      if (other) this.touching.add(id);
      else this.touching.delete(id);
      if (lostMs < HIT_MS || other) continue;
      if (nearPlayer) this.hits.player++;
      else if (city.spatialGrid.postsNear(me.x, me.z, 4).some((post) => isInCarsWay(post, me.y) && carsTouch(me, { ...post, y: me.y }, 0.6))) this.hits.post++;
      else this.hits.wall++;
    }
    if (!chasing) return;
    this.chased++;
    if (!seen) this.unseen++;
  }
}

const [levelId = 'midtown', tier = 'normal', seed = '1', seconds = '60', use, numbers = '{}'] = process.argv.slice(2);
const level = getLevel(levelId);
const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
const { vehicle, police } = sim;
sim.setDifficulty(tier as DifficultyTier);
if (use) Object.assign(police.tuning.ways, { use, ...JSON.parse(numbers) });
const event = level.missions.find((m) => m.kind === 'escape');
if (!event) throw new Error(`No escape in ${levelId}.`);
sim.startMission(event.id);

const costs: number[] = [];
const update = police.update.bind(police);
police.update = (world, ctx) => {
  const from = performance.now();
  update(world, ctx);
  costs.push(performance.now() - from);
};

const counted = new CopDriving();
const wander = new RoadWanderer(sim.city.roadGraph, createRng(Number(seed)));
const eyes = new AiLookAhead();
const inputs = { throttle: 0, brake: 0, steer: 0, handbrake: false };
let backSec = 0;
for (let i = 0; i < Number(seconds) * 60; i++) {
  const { position } = vehicle;
  const heading = vehicleHeading(vehicle);
  const [fwdX, fwdZ] = [-Math.sin(heading), -Math.cos(heading)];
  sim.setBubbleView({ camX: position.x - fwdX * 6, camZ: position.z - fwdZ * 6, fwdX, fwdZ, cosHalfFov: Math.cos(0.9), fogRangeM: 520 }, 'noon', 1);
  const { waypoint, after, stuck } = wander.update(position.x, position.z, fwdX, fwdZ, vehicle.grindsOnWall ? 0 : vehicle.forwardSpeedMs, DT, null);
  if (stuck) backSec = 1.6;
  if (backSec > 0) {
    backSec -= DT;
    backOutInputs(vehicle, waypoint.x, waypoint.z, inputs);
  } else {
    driveToward(vehicle, { x: waypoint.x, z: waypoint.z, speed: 34, next: after, cornerAccel: 7 }, inputs);
    eyes.apply(vehicle, sim.city.spatialGrid, waypoint.x, waypoint.z, inputs);
  }
  if (!sim.missions.eventRunning) sim.startMission(event.id);
  if (vehicle.health < 40) vehicle.repairAll();
  sim.setPlayerInput({ ...inputs });
  sim.step(DT);
  counted.count(sim);
}

costs.sort((a, b) => a - b);
const { hits, km, copSteps, standing, chased, unseen } = counted;
const perKm = (n: number): number => Number((n / Math.max(0.001, km)).toFixed(2));
const percent = (n: number, of: number): number => Number(((100 * n) / Math.max(1, of)).toFixed(1));
console.log(JSON.stringify({
  level: levelId, tier, seed: Number(seed), use: police.tuning.ways.use,
  hitsPerKm: Object.fromEntries(Object.entries(hits).map(([what, n]) => [what, perKm(n)])),
  standingPct: percent(standing, copSteps), unseenPct: percent(unseen, chased), copKm: Number(km.toFixed(1)), copMs: Number(((km * 1000) / Math.max(DT, copSteps * DT)).toFixed(1)),
  policeMs: { average: Number((costs.reduce((a, b) => a + b, 0) / costs.length).toFixed(3)), worst1Pct: Number(costs[Math.floor(costs.length * 0.99)].toFixed(3)) },
}));
