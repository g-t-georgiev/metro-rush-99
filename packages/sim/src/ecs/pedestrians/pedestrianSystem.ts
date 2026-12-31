import { type ECSWorld, System, type SystemContext } from '@metro/shared';
import { flatLength, vec3 } from '../../engine/math';
import type { StaticCollider } from '../../engine/physics';
import { PEOPLE_TUNING } from '../../game/content/peopleTuning';
import type { SidewalkNetwork } from '../../game/pedestrianRules';
import { PedestrianBrainComponent, PedestrianCompanionComponent, PlayerVehicleComponent } from '../components';
import { HonkEvent } from '../events';
import { CityResource } from '../resources';
import { PedestrianCompanions } from './companions';
import { PedestrianFear } from './fear';
import { HazardField } from './hazards';
import { PedestrianReflexes } from './reflexes';
import { PedestrianShouts } from './shouts';
import { stepsToNextTurn } from '../thinkTurns';
import { isAbout } from '../walkersNear';
import { PeopleStream } from './peopleStream';
import { getSidewalkNetwork, settleWalkers } from './sidewalks';
import { PedestrianWalk } from './walking';
import { keepPedestrianOutOfWalls, pedestrianBody, pointInsideWallOrWater } from './walls';

/** A walker takes a few centimetres a step, so these needn't be checked on every one. */
const WALL_CHECK_EVERY_STEPS = 4;

/**
 * Runs the people of the city: each job (what they fear, how they react, walk
 * and keep together) is a class of its own; this says who does what, and when.
 */
export class PedestrianAISystem extends System {
  public readonly name = 'PedestrianAISystem';
  /** Who is moved nearer to the player, and how many are out. */
  public readonly around = new PeopleStream();
  private readonly field = new HazardField();
  private readonly reflexes = new PedestrianReflexes(this.field);
  private readonly fear = new PedestrianFear();
  private readonly shouts = new PedestrianShouts();
  private readonly walking = new PedestrianWalk();
  private readonly companions = new PedestrianCompanions();
  private readonly nearbyColliders: StaticCollider[] = [];
  private readonly checkColliders: StaticCollider[] = [];
  private readonly peds: PedestrianBrainComponent[] = [];
  /** Those of them who are out. */
  private readonly about: PedestrianBrainComponent[] = [];
  private readonly body = pedestrianBody();
  private settledFor: SidewalkNetwork | null = null;
  /** Counts steps, to share the slower checks out between walkers. */
  private tick = 0;

  public update(world: ECSWorld, ctx: SystemContext): void {
    const players = world.query(PlayerVehicleComponent);
    if (players.length === 0) return;
    const player = world.requireComponent(players[0], PlayerVehicleComponent);
    const city = world.getResource(CityResource)?.city;
    this.tick++;
    this.walking.begin();
    this.shouts.update(ctx.dt);
    this.field.gather(world, player, ctx.dt);
    this.field.file();

    const honks = world.events.read(HonkEvent);
    const ids = world.query(PedestrianBrainComponent);
    this.peds.length = this.about.length = 0;
    for (const id of ids) {
      const ped = world.requireComponent(id, PedestrianBrainComponent);
      this.peds.push(ped);
      if (isAbout(world, id)) this.about.push(ped);
    }
    this.fear.update(world, this.about, player, ctx.dt);

    const isBlocked = city ? (x: number, z: number) => pointInsideWallOrWater(city, x, z, this.checkColliders) : undefined;
    const net = getSidewalkNetwork(city?.bake, isBlocked);
    const onRoad = net?.onRoad;
    if (net && this.settledFor !== net) {
      this.settledFor = net;
      settleWalkers(world, net);
      this.companions.gather(world, isBlocked, onRoad);
    }
    this.companions.update(world);
    this.around.begin(world);

    for (let i = 0; i < ids.length; i++) {
      const ped = this.peds[i];
      const follows = world.hasComponent(ids[i], PedestrianCompanionComponent);
      if (!follows && city && net && (this.tick + i) % PEOPLE_TUNING.around.everySteps === 0 && this.around.update(world, ids[i], i, player, city, net)) {
        this.companions.gather(world, isBlocked, onRoad, ids[i]);
      }
      if (!isAbout(world, ids[i])) continue;
      // Start of this step's pose, for render interpolation (AgentVisualSyncSystem).
      vec3.copy(ped.prevPosition, ped.position);
      ped.prevHeadingRad = ped.headingRad;
      const hazards = this.field.near(ped.position.x, ped.position.z);
      // Everybody minds cars and horns in every step.
      const reaction = this.reflexes.react(ped, hazards, honks, city, onRoad);
      if (reaction) {
        ped.glideSteps = 0;
        this.fear.frighten(ped, PEOPLE_TUNING.fear[reaction]);
        this.shouts.react(world, ids[i], ped, reaction);
      }
      if (ped.glideSteps > 0) {
        glideOn(ped);
        if (this.reflexes.keepClear(ped, hazards, ctx.dt, isBlocked)) ped.touchingWall = true;
        continue;
      }
      // They think and walk for all the steps until their next turn, so that there is never a way to catch up.
      const steps = this.stepsFor(ped, i, player, follows);
      const dt = steps * ctx.dt;
      ped.hopCooldown = Math.max(0, ped.hopCooldown - dt);
      ped.shoutRestSec = Math.max(0, ped.shoutRestSec - dt);

      if (!this.reflexes.animate(ped, dt)) {
        const { x, z } = ped.position;
        const around = this.field.inTheWay(ped.position.x, ped.position.z);
        ped.hemmedIn = around.length > 0;
        if (follows) this.companions.walk(world, ids[i], ped, around, dt, isBlocked, onRoad);
        else this.walking.walk(ped, around, steps, ctx.dt, ctx.elapsedTime, city, net, isBlocked);
        spread(ped, x, z, steps);
      }

      // Out of solid buildings and walls: every step of a dive or along a wall, now and then otherwise.
      if (city?.spatialGrid && (ped.diveTimer > 0 || ped.touchingWall || (this.tick + i) % WALL_CHECK_EVERY_STEPS === 0)) {
        ped.touchingWall = keepPedestrianOutOfWalls(ped, this.body, city, this.nearbyColliders);
      }
      if (this.reflexes.keepClear(ped, hazards, ctx.dt, isBlocked)) ped.touchingWall = true;
    }
  }

  /** Those who wait at one crossing think together, as they line up by turns. */
  private stepsFor(ped: PedestrianBrainComponent, i: number, { vehicle }: PlayerVehicleComponent, follows: boolean): number {
    if (ped.diveTimer > 0 || ped.hopTimer > 0 || ped.hemmedIn) return 1;
    // On the street: drivers wait for them, and only until they are over.
    if (ped.crossing && (follows || (ped.walkT > 0 && ped.walkT < 1))) return 1;
    const { x, z } = ped.crossing?.node ?? ped.position;
    return stepsToNextTurn(PEOPLE_TUNING.think, flatLength(x - vehicle.position.x, z - vehicle.position.z), this.tick, ped.crossing?.node.id ?? i);
  }
}

/** Who thinks every few steps still walks in each: the way chosen from (x, z) is spread over them. */
function spread(ped: PedestrianBrainComponent, x: number, z: number, steps: number): void {
  if (steps <= 1) return;
  ped.glideX = (ped.position.x - x) / steps;
  ped.glideZ = (ped.position.z - z) / steps;
  ped.glideSteps = steps;
  ped.position.x = x;
  ped.position.z = z;
  glideOn(ped);
}

function glideOn(ped: PedestrianBrainComponent): void {
  if (ped.glideSteps === 0) return;
  ped.glideSteps--;
  ped.position.x += ped.glideX;
  ped.position.z += ped.glideZ;
}
