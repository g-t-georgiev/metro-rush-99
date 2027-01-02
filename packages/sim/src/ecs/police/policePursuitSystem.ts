import { atHeat } from '@metro/content';
import { PoliceTuning } from '@metro/content';
import { ECSWorld, System, SystemContext } from '@metro/shared';
import { flatLength } from '../../engine/math';
import { shiftedTier } from '../../game/content/difficulty';
import { stepOf } from '../../game/mission/blocks';
import { DifficultyTier } from '../../game/missions';
import { VelocityCameraFrustum } from '../../game/trafficBubble';
import { ActiveComponent, KinematicBodyComponent, PlayerVehicleComponent, PoliceBrainComponent, RouteFollowerComponent, SteeringComponent } from '../components';
import { CityResource, MissionResource } from '../resources';
import { PoliceChaseSystem } from './policeChaseSystem';
import { PoliceControlRoom } from './policeControlRoom';
import { PoliceDriving } from './policeDriving';
import { PoliceJamSystem } from './policeJamSystem';
import { PoliceHuntSystem } from './policeHuntSystem';
import { PoliceHeatSystem } from './policeHeatSystem';
import { callOffHelicopter, PoliceHelicopterSystem } from './policeHelicopterSystem';
import { PoliceLearnSystem } from './policeLearnSystem';
import { PolicePatrolSystem } from './policePatrolSystem';
import { PoliceRadioSystem } from './policeRadioSystem';
import { PoliceReportSystem } from './policeReportSystem';
import { PoliceSpottedSystem } from './policeSpottedSystem';
import { liftRoadblock, PoliceRoadblockSystem } from './policeRoadblockSystem';
import { PoliceSightSystem } from './policeSightSystem';
import { PoliceStandbySystem } from './policeStandbySystem';
import { ActiveRoadblock, PoliceState, replan } from './policeState';

/** A car this far from its place in a roadblock no longer stands in it. */
const BLOCK_MOVED_M = 2;

/**
 * The police: works out what this step is about, then runs one system per job
 * over the state they share. What the rest of the game asks or tells the
 * police goes through here.
 */
export class PolicePursuitSystem extends System {
  public readonly name = 'PolicePursuitSystem';
  public readonly state = new PoliceState();
  /** Gives every order a unit gets. */
  public readonly control = new PoliceControlRoom(this.state);
  /** The player's difficulty. */
  private base: DifficultyTier = this.state.difficulty;
  /** In the order they run. */
  private readonly jobs: readonly Pick<System, 'name' | 'update'>[];

  constructor() {
    super();
    const { state, control } = this;
    const driving = new PoliceDriving(state);
    this.jobs = [
      new PoliceSightSystem(state, control),
      new PoliceHelicopterSystem(state, control),
      new PoliceHeatSystem(state, control),
      new PoliceLearnSystem(state),
      new PoliceSpottedSystem(state),
      control.operators,
      control.calls,
      new PoliceRoadblockSystem(state, control),
      { name: control.front.name, update: (world, ctx) => control.front.update(world, ctx, (at, x, z) => driving.corridorClear(world.requireResource(CityResource).city, at.x, at.y, at.z, x, at.y, z)) },
      new PoliceJamSystem(state),
      control.handOvers,
      { name: control.intercepts.name, update: (world, ctx) => control.intercepts.update(world, ctx, (city, from, headingRad, to) => driving.roadM(city, from, headingRad, to)) },
      control.team,
      control.chase,
      new PoliceStandbySystem(state, control),
      new PolicePatrolSystem(state),
      new PoliceHuntSystem(state, driving, control),
      new PoliceChaseSystem(state, driving, control.front.frame),
      new PoliceReportSystem(state, control),
      new PoliceRadioSystem(state, control),
    ];
  }

  public get density(): number {
    return this.state.density;
  }

  public set density(v: number) {
    this.state.density = v;
  }

  /** The player's difficulty; a mission can have police harder or easier than that. */
  public get difficulty(): DifficultyTier {
    return this.base;
  }

  public set difficulty(v: DifficultyTier) {
    this.base = v;
    this.state.difficulty = v;
  }

  public get random(): () => number {
    return this.state.random;
  }

  public set random(v: () => number) {
    this.state.random = v;
  }

  public get arresting(): boolean {
    return this.state.arresting;
  }

  public set arresting(v: boolean) {
    this.state.arresting = v;
  }

  public get frustum(): VelocityCameraFrustum | null {
    return this.state.frustum;
  }

  public set frustum(v: VelocityCameraFrustum | null) {
    this.state.frustum = v;
  }

  public get roadblock(): ActiveRoadblock | null {
    return this.state.roadblock;
  }

  public set roadblock(v: ActiveRoadblock | null) {
    this.state.roadblock = v;
  }

  public get escape(): PoliceState['escape'] {
    return this.state.escape;
  }

  public set escape(v: PoliceState['escape']) {
    this.state.escape = v;
  }

  /**
   * The escape while it is running. Won, lost or left, its cops go back to the
   * usual rules; it is only put by, as a rewind can lead back into it.
   */
  public escapeNow(world: ECSWorld): PoliceState['escape'] {
    const missions = world.getResource(MissionResource)?.manager;
    return !missions || missions.eventRunning ? this.state.escape : null;
  }

  public get tuning(): Readonly<PoliceTuning> {
    return this.state.tuning;
  }

  public get anyChasing(): boolean {
    return this.state.anyChasing;
  }

  public get searching(): boolean {
    return this.state.searching;
  }

  /** How many cars the chase takes now. */
  public get wantedCars(): number {
    return this.state.wantedCars;
  }

  /** No free car is near enough to call. */
  public get shortOfCars(): boolean {
    return this.state.shortOfCars;
  }

  public get heatLevel(): number {
    return this.state.heatLevel;
  }

  /** The helicopter is gone at once, as for a time trial. */
  public callOffHelicopter(world: ECSWorld): void {
    callOffHelicopter(world, this.tuning.helicopter.restSec);
  }

  /** Ends every chase, and starts none for `sec` seconds. */
  public standDown(sec: number): void {
    this.state.standDown(sec);
  }

  /**
   * After a rewind, which puts back the cars, the chase, its heat and its
   * roadblock (`RewindMemory`): everyone picks their way afresh, and a
   * roadblock whose cars do not stand where they were put is over.
   */
  public afterRewind(world: ECSWorld): void {
    const { state: s } = this;
    for (const id of world.query(PoliceBrainComponent)) replan(world.requireComponent(id, PoliceBrainComponent));
    const block = s.roadblock;
    if (!block) return;
    const stands = block.cops.every((id, i) => {
      if (!world.getComponent(id, PoliceBrainComponent)?.roadblock) return true;
      const at = world.requireComponent(id, KinematicBodyComponent).body.position;
      return flatLength(at.x - block.slots[i].x, at.z - block.slots[i].z) < BLOCK_MOVED_M;
    });
    if (!stands) liftRoadblock(world, s, this.control);
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    if (!this.begin(world, ctx.dt)) return;
    for (const job of this.jobs) {
      job.update(world, ctx);
      world.probe?.ran(job.name);
    }
  }

  /** What every job wants to know about this step; false with no city or no player. */
  private begin(world: ECSWorld, dt: number): boolean {
    const players = world.query(PlayerVehicleComponent);
    if (!world.getResource(CityResource) || players.length === 0) return false;
    const { state: s } = this;
    const { step } = s;
    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const missions = world.getResource(MissionResource)?.manager;
    const scene = missions?.eventRunning ? stepOf(missions.getCurrentMission())?.scene : undefined;
    s.difficulty = shiftedTier(this.base, scene?.policeShift ?? 0);
    step.playerId = players[0];
    step.player = player;
    step.wasMs = step.speedMs;
    step.speedMs = flatLength(player.velocity.x, player.velocity.z);
    step.escape = this.escapeNow(world);
    s.calmSec = Math.max(0, s.calmSec - dt);
    step.grace = !missions?.eventRunning && s.graceSec > 0;
    s.graceSec = missions?.eventRunning ? s.tuning.notice.afterEventSec : Math.max(0, s.graceSec - dt);
    s.noPinSec = Math.max(0, s.noPinSec - dt);
    s.recentImpactTimer = Math.max(0, s.recentImpactTimer - dt);
    step.huntInSec = scene?.police === 'hunt' && missions?.state === 'active' ? s.tuning.hunt.headStartSec - missions.elapsed : Infinity;
    step.hunt = step.huntInSec <= 0;
    step.immune = (player.config.archetypeId === 'interceptor_gt' || s.calmSec > 0 || scene?.police === 'off') && !step.escape && !step.hunt;
    step.loseAfterSec = step.escape ? s.tuning.escape.hiddenSec : atHeat(s.tuning.lose.hiddenSec, s.heatLevel);
    step.cops = world.query(PoliceBrainComponent, RouteFollowerComponent, KinematicBodyComponent, SteeringComponent, ActiveComponent);
    step.escapeCops = step.escape ? Math.min(step.cops.length, step.escape.copCount) : 0;
    const missionState = missions?.state ?? 'active';
    // The escape's cops wait behind the start line, then all set off at once.
    step.waiting = step.escape !== null && missionState === 'idle';
    if (missionState === 'active') this.control.events.startEscape(world);
    return true;
  }
}
