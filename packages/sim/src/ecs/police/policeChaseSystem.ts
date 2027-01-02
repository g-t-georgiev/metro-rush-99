import { atHeat } from '@metro/content';
import { type ECSWorld, type EntityId, System, type SystemContext } from '@metro/shared';
import { flatLength } from '../../engine/math';
import type { CitySim } from '../../game/citySim';
import type { TeamFrame } from '../../game/policeTactics';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, RouteFollowerComponent, SteeringComponent } from '../components';
import { CityResource } from '../resources';
import { type CopTurn, driveBy, type PoliceBehavior } from './behaviors/behavior';
import { CutOff } from './behaviors/cutOff';
import { DriveOn } from './behaviors/driveOn';
import { FrontDriver } from './behaviors/frontDriver';
import { GapEntry } from './behaviors/gapEntry';
import { HoldBeside } from './behaviors/holdBeside';
import { PullUp } from './behaviors/pullUp';
import { Pursue } from './behaviors/pursue';
import { Ram } from './behaviors/ram';
import { SearchAround } from './behaviors/searchAround';
import { TeamPlace } from './behaviors/teamPlace';
import { copHelp } from './copHelp';
import type { PoliceDriving } from './policeDriving';
import { LEVEL_APART_M, type PoliceState, reserveUnit } from './policeState';
import { YardExit } from './yardExit';

/** Has every cop who is not on patrol do the first thing on its job's list that fits. Who does what is ChaseDesk's and TeamDesk's. */
export class PoliceChaseSystem extends System {
  public readonly name = 'PoliceChaseSystem';
  /** What one on the chase does, the most pressing first. */
  private readonly chase: readonly PoliceBehavior[];
  /** What one who gave up does before it goes back on patrol. */
  private readonly afterwards: readonly PoliceBehavior[];
  private readonly yards = new YardExit();

  constructor(private readonly state: PoliceState,
    private readonly driving: PoliceDriving,
    /** The player, as FrontDesk sees them. */
    ahead: Readonly<TeamFrame>,
  ) {
    super();
    const gaps = new GapEntry(state, driving);
    this.chase = [
      new HoldBeside(state),
      gaps.waiting,
      new PullUp(state),
      gaps,
      new CutOff(state, driving),
      new SearchAround(state, driving),
      new FrontDriver(state, ahead),
      new TeamPlace(state, driving),
      new Ram(state),
      new Pursue(state, driving),
    ];
    this.afterwards = [new DriveOn(state, driving)];
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    this.driveAll(world, ctx);
    const { cops, player } = this.state.step;
    const { gap, patrol } = this.state.tuning;
    const { city } = world.requireResource(CityResource);
    for (let i = 0; i < cops.length; i++) {
      const id = cops[i];
      const p = world.requireComponent(id, PoliceBrainComponent);
      if (!p.chasing && p.searchTimer <= 0) continue;
      if (p.roadblock || p.wrecked || p.holding || p.frontTurning || !world.requireComponent(id, ActiveComponent).active) continue;
      const kin = world.requireComponent(id, KinematicBodyComponent);
      const { x, z } = kin.body.position;
      const steer = world.requireComponent(id, SteeringComponent);
      const toPlayerM = flatLength(player.position.x - x, player.position.z - z);
      // The player is gone from there: whoever is still in the gap backs out of it.
      if (p.gapPart === 'none' && (!this.state.step.felt || toPlayerM > gap.fromM)) this.yards.drive(city, p, world.requireComponent(id, RouteFollowerComponent), kin, steer, this.state.obstacleOf.get(id), this.state.obstacles, patrol.backOut, ctx.dt);
      // After everything that sets its goal.
      this.driving.ways.steer(world, city, id, i, p, kin, steer, ctx.dt);
    }
  }

  private driveAll(world: ECSWorld, ctx: SystemContext): void {
    const { cops, escapeCops, waiting, immune } = this.state.step;
    const { city } = world.requireResource(CityResource);
    for (const b of this.chase) b.begin?.(world);
    for (let i = 0; i < cops.length; i++) {
      const id = cops[i];
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      const p = world.requireComponent(id, PoliceBrainComponent);
      // Behind the line of an escape, out of action, or parked across the street with the lights going.
      if ((waiting && i < escapeCops) || p.wrecked || p.roadblock) world.requireComponent(id, SteeringComponent).stop();
      else if (p.chasing) this.chaseOn(this.turnOf(world, city, id, i, p, ctx));
      else if (!immune && p.searchTimer > 0 && p.heatTimer <= 0) driveBy(this.afterwards, this.turnOf(world, city, id, i, p, ctx));
    }
  }

  private chaseOn(cop: CopTurn): void {
    driveBy(this.chase, cop);
    cop.steer.setHelp(cop.help);
  }

  private turnOf(world: ECSWorld, city: CitySim, id: EntityId, index: number, brain: PoliceBrainComponent, { dt, elapsedTime }: SystemContext): CopTurn {
    const { state: s, driving } = this;
    const { position: player } = s.step.player;
    const kin = world.requireComponent(id, KinematicBodyComponent);
    const { body } = kin;
    const sameLevel = Math.abs(player.y - body.position.y) <= LEVEL_APART_M;
    const toPlayerM = flatLength(player.x - body.position.x, player.z - body.position.z);
    const help = copHelp(city, s, brain, body.position);
    const baseMs = s.tuning.chase.speedMs * (reserveUnit(s, brain)?.speedFactor ?? 1);
    return {
      world,
      city,
      id,
      index,
      brain,
      kin,
      body,
      steer: world.requireComponent(id, SteeringComponent),
      cornerAccel: driving.grip(kin.vehicle),
      sameLevel,
      toPlayerM,
      straight: brain.chasing && sameLevel && toPlayerM < s.tuning.bust.brakeFromM && driving.straightThere(city, brain, body.position, player, dt),
      baseMs,
      chaseMs: baseMs * atHeat(s.tuning.chase.heatFactor, s.heatLevel) * (kin.vehicle?.pull.topSpeed ?? 1) * help.topSpeed,
      help,
      roomM: Infinity,
      dt,
      elapsedTime,
    };
  }
}
