import { runKey } from '../game/mission/stages';
import { ECSWorld, System, SystemContext } from '@metro/shared';
import type { DriveInputs } from '../engine/input/types';
import { quat, vec3 } from '../engine/math';
import { stepDynamicProps } from '../engine/physics';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PlayerVehicleComponent,
  PoliceBrainComponent,
  TailTargetComponent,
  TransformComponent,
  VehicleInputComponent,
} from './components';
import { goalOf } from '../game/mission/blocks';
import { emptyWorldState, MissionWorldState, playerStartedDriving } from '../game/missions';
import { servePit } from '../game/pits';
import { StuntMeter } from '../game/stuntScore';
import { MISSION_RULES } from '../game/content/missionRules';
import { copBeside } from './police/copBeside';
import { CityResource, MissionResource } from './resources';

/*
 * The fixed-step systems every simulation runs, on the client and on the
 * game server: the player's car, the breakable props and the mission.
 * Nothing here draws, plays sound, reads devices or talks to the network.
 */

/** A correction's visual offset shrinks by e every this many seconds. */
const CORRECTION_SMOOTH_S = 0.1;
const IDENTITY_Q = quat.identity();
const BRAKED: DriveInputs = { throttle: 0, brake: 0, steer: 0, handbrake: true };

export class VehiclePhysicsSystem extends System {
  public readonly name = 'VehiclePhysicsSystem';
  /**
   * Runs at the start of every physics step, after the input systems have
   * set this step's controls: the client's prediction records them here.
   */
  public beforeStep: (() => void) | null = null;
  /** The player's car is held on its brakes, whatever they press. */
  public braked = false;

  public update(world: ECSWorld, ctx: SystemContext): void {
    const cityRes = world.getResource(CityResource);
    if (!cityRes) return;
    const { city } = cityRes;
    this.beforeStep?.();

    city.updateDynamicWorld(ctx.elapsedTime);

    const carEntities = world.query(PlayerVehicleComponent, VehicleInputComponent, TransformComponent);
    for (let i = 0; i < carEntities.length; i++) {
      const id = carEntities[i];
      const car = world.requireComponent(id, PlayerVehicleComponent);
      const input = world.requireComponent(id, VehicleInputComponent);
      const tf = world.requireComponent(id, TransformComponent);

      car.vehicle.step(
        this.braked ? BRAKED : input.inputs,
        city.spatialGrid,
        city.propGrid,
        city.halfExtent,
        ctx.dt,
        city.getSurfaceAt,
        city.getSurfaceMaterialAt,
      );

      // Drawn where it is, plus what is left of a correction's offset (see PlayerVehicleComponent).
      const off = car.renderOffset;
      const turn = car.renderTurn;
      vec3.add(tf.prevPosition, car.vehicle.prevPosition, off);
      quat.multiply(tf.prevRotation, turn, car.vehicle.prevRotation);
      const keep = Math.exp(-ctx.dt / CORRECTION_SMOOTH_S);
      if (vec3.lenSq(off) > 1e-8 || turn.w < 0.999999) {
        vec3.scale(off, off, keep);
        quat.slerp(turn, IDENTITY_Q, turn, keep);
      } else {
        vec3.set(off, 0, 0, 0);
        quat.setIdentity(turn);
      }
      vec3.add(tf.position, car.vehicle.position, off);
      quat.multiply(tf.rotation, turn, car.vehicle.rotation);
    }
  }
}

export class PropSimulationSystem extends System {
  public readonly name = 'PropSimulationSystem';

  public update(world: ECSWorld, ctx: SystemContext): void {
    const cityRes = world.getResource(CityResource);
    if (!cityRes) return;
    stepDynamicProps(cityRes.city.props, cityRes.city.halfExtent, ctx.dt);
    cityRes.city.propGrid.rebuild();
  }
}

/** Steps the current mission (timer, checkpoints, laps, smash count) from the player's car. */
export class MissionSystem extends System {
  public readonly name = 'MissionSystem';
  public override readonly phase = 'gameplay' as const;
  private readonly forwardTmp = vec3.create();
  private readonly worldState: MissionWorldState = emptyWorldState();
  private readonly tailTmp = { x: 0, z: 0, stopIndex: 0, arrived: false };
  private readonly stunts = new StuntMeter();
  private lastHealth = 100;
  private lastMissionKey = '';

  public update(world: ECSWorld, ctx: SystemContext): void {
    const players = world.query(PlayerVehicleComponent);
    const missions = world.getResource(MissionResource);
    if (players.length === 0 || !missions) return;

    const { vehicle } = world.requireComponent(players[0], PlayerVehicleComponent);
    quat.getForward(this.forwardTmp, vehicle.rotation);
    const input = world.getComponent(players[0], VehicleInputComponent);
    const playerStarted = playerStartedDriving(input?.inputs.throttle ?? 0, vehicle.forwardSpeedMs);
    const { manager } = missions;
    const mission = manager.getCurrentMission();

    // A new or restarted mission starts its stunt chain and damage count afresh.
    const key = `${runKey(mission)}:${manager.state === 'idle' ? 'idle' : 'run'}`;
    if (key !== this.lastMissionKey) {
      this.lastMissionKey = key;
      this.stunts.reset();
      this.lastHealth = vehicle.health;
    }

    const w = this.worldState;
    w.damageTaken = Math.max(0, this.lastHealth - vehicle.health);
    this.lastHealth = vehicle.health;
    const speedMs = Math.hypot(vehicle.velocity.x, vehicle.velocity.z);
    w.stuntPoints =
      goalOf(mission, 'stunts') || mission.smallGoals?.some((g) => g.type === 'stunts')
        ? this.stunts.step(
            { airborne: vehicle.groundedCount === 0, drifting: vehicle.isDrifting, speedMs, impactDeltaV: vehicle.lastImpactDeltaV },
            ctx.dt,
          )
        : 0;
    w.speedMs = speedMs;
    w.nitro = vehicle.isNitroActive;
    this.countCops(world, vehicle);
    w.tailTarget = goalOf(mission, 'follow') ? this.tailTarget(world, runKey(mission)) : null;

    manager.step(vehicle.position, this.forwardTmp, vehicle.propsSmashed, ctx.dt, playerStarted, vehicle.disabledTimer > 0, w);
    if (manager.takePit()) {
      servePit(vehicle);
      this.lastHealth = vehicle.health;
    }
  }

  /** The stunt chain multiplier now, for the HUD. */
  public get stuntMultiplier(): number {
    return this.stunts.multiplier;
  }

  private countCops(world: ECSWorld, vehicle: Parameters<typeof copBeside>[1]): void {
    const w = this.worldState;
    w.copsChasing = 0;
    w.copClose = copBeside(world, vehicle, MISSION_RULES.arrest);
    const cops = world.query(PoliceBrainComponent, KinematicBodyComponent);
    for (let i = 0; i < cops.length; i++) {
      if (!world.requireComponent(cops[i], PoliceBrainComponent).chasing) continue;
      w.copsChasing++;
    }
  }

  private tailTarget(world: ECSWorld, key: string): MissionWorldState['tailTarget'] {
    const targets = world.query(TailTargetComponent, KinematicBodyComponent, ActiveComponent);
    for (let i = 0; i < targets.length; i++) {
      const t = world.requireComponent(targets[i], TailTargetComponent);
      if (t.runKey !== key) continue;
      const { body } = world.requireComponent(targets[i], KinematicBodyComponent);
      const out = this.tailTmp;
      out.x = body.position.x;
      out.z = body.position.z;
      out.stopIndex = t.stopIndex;
      out.arrived = t.arrived;
      return out;
    }
    return null;
  }
}
