import {
  DRIVE_RULES,
  GHOST_SAMPLE_STEPS,
  GhostTrackDTO,
  isRaceMission,
  KEYFRAME_STEPS,
  KEYFRAME_TOLERANCE,
  pushGhostSample,
  runCarConfig,
  RunRecordingDTO,
  runInputSteps,
  runStepCount,
  SIM_DT,
} from '@metro/shared';
import { quat, vec3 } from '../engine/math';
import { RaycastVehicle, stepDynamicProps } from '../engine/physics';
import type { CityBake } from '../game/cityBake';
import { createCitySim } from '../game/citySim';
import { difficultyLevel } from '../game/content/difficulty';
import { MissionDefinition, MissionManager, playerStartedDriving } from '../game/missions';
import { servePit } from '../game/pits';
import { layCones } from '../game/slalomCones';
import { getVehicleArchetype, isKnownVehicleId, vehicleFitsClass } from '../game/vehicles';
import { carStateError, loadCarState, saveCarState } from './netCar';
import { PlayerCar } from './playerCar';

/** What a run is checked against: the level's baked city and its missions. */
export interface ReplayLevel {
  bake: CityBake;
  missions: readonly MissionDefinition[];
  /** Where its records are kept (`timeTrialTrack`); the level id when left out. */
  track?: string;
}

export type ReplayResult =
  | { ok: true; timeMs: number; track: GhostTrackDTO; worstError: number }
  | { ok: false; reason: string };

/**
 * Makes a ghost track while a run is driven: a pose every
 * `GHOST_SAMPLE_STEPS` steps once the mission clock runs. The server's check
 * and the client's own recording sample the same way.
 */
export class GhostSampler {
  public readonly track: GhostTrackDTO = { t0: 0, p: [] };
  private activeSteps = 0;

  public afterStep(state: MissionManager['state'], elapsedSec: number, vehicle: RaycastVehicle): void {
    if (state !== 'active' && state !== 'completed') return;
    if (this.activeSteps % GHOST_SAMPLE_STEPS === 0) {
      if (this.activeSteps === 0) this.track.t0 = elapsedSec;
      pushGhostSample(this.track, {
        position: [vehicle.position.x, vehicle.position.y, vehicle.position.z],
        rotation: [vehicle.rotation.x, vehicle.rotation.y, vehicle.rotation.z, vehicle.rotation.w],
        velocity: [vehicle.velocity.x, vehicle.velocity.y, vehicle.velocity.z],
      });
    }
    this.activeSteps++;
  }
}

/** Why a run driven before an update is not posted, in the player's words. */
export const OUTDATED_RUN = 'the game was updated after this run, so it can no longer be checked; your best on this device is kept';

const fail = (reason: string): ReplayResult => ({ ok: false, reason });

/**
 * Drives a recorded time trial again, headless, the way the client's
 * `Simulation` drove it (physics, props, mission clock, river), and says
 * whether it holds up: each second must end within `KEYFRAME_TOLERANCE` of
 * the recorded keyframe (the car is then put exactly on it), the mission
 * must be won on the last step, and the time is this drive's own clock.
 * The poses on the way make the ghost.
 */
export function replayRun(rec: RunRecordingDTO, level: ReplayLevel): ReplayResult {
  // Most old runs still hold up; one that does not is no fault of its driver.
  const drivenWrong = (reason: string) => fail(rec.rules === DRIVE_RULES ? reason : OUTDATED_RUN);
  const mission = level.missions.find((m) => m.id === rec.missionId);
  if (!mission || !isRaceMission(mission)) return fail('Not a race on this level');
  if (!isKnownVehicleId(rec.vehicleId)) return fail('Unknown car');
  if (!vehicleFitsClass(rec.vehicleId, mission.carClass)) return fail(`Not a ${mission.carClass} car`);
  const total = runStepCount(rec.inputs);
  if (rec.keyframes.length !== Math.floor(total / KEYFRAME_STEPS)) return fail('Keyframes do not match the inputs');

  const city = createCitySim(level.bake);
  const cfg = runCarConfig(rec, mission.kind === 'circuit', difficultyLevel(rec.difficulty).damageFactor);
  city.setCircuitMode(cfg.circuit);
  const vehicle = new RaycastVehicle();
  vehicle.applyArchetype(getVehicleArchetype(rec.vehicleId));
  vehicle.weatherGripMultiplier = cfg.grip;
  vehicle.difficultyDamageScale = cfg.damageScale;
  const car = new PlayerCar(vehicle, city);
  const missions = new MissionManager(level.missions, level.bake.roadGraph);
  missions.difficulty = rec.difficulty;
  missions.startMissionById(mission.id, 0);
  car.teleport(mission.spawn);
  layCones(city, mission);

  const sampler = new GhostSampler();
  const fwd = vec3.create();
  let worldTime = rec.worldTime;
  let step = 0;
  let worstError = 0;
  for (const s of runInputSteps(rec.inputs)) {
    if (missions.state !== 'idle' && missions.state !== 'active') return drivenWrong('Inputs go on after the run ended');
    if (step > 0) worldTime += SIM_DT;
    step++;
    vehicle.manualGear = s.gear;
    vehicle.transmissionMode = s.manual ? 'manual' : 'auto';
    city.updateDynamicWorld(worldTime);
    vehicle.step(s, city.spatialGrid, city.propGrid, city.halfExtent, SIM_DT, city.getSurfaceAt);
    stepDynamicProps(city.props, city.halfExtent, SIM_DT);
    city.propGrid.rebuild();
    quat.getForward(fwd, vehicle.rotation);
    missions.step(
      vehicle.position,
      fwd,
      vehicle.propsSmashed,
      SIM_DT,
      playerStartedDriving(s.throttle, vehicle.forwardSpeedMs),
      vehicle.disabledTimer > 0,
    );
    if (missions.takePit()) servePit(vehicle);
    car.afterPhysics(SIM_DT);

    if (step % KEYFRAME_STEPS === 0) {
      const key = rec.keyframes[step / KEYFRAME_STEPS - 1];
      const error = carStateError(saveCarState(car), key);
      worstError = Math.max(worstError, error);
      if (!(error <= KEYFRAME_TOLERANCE)) return drivenWrong(`The car could not have driven second ${step / KEYFRAME_STEPS} that way`);
      loadCarState(car, key);
    }

    // Read again: this step may have ended the run.
    const state = missions.state as MissionManager['state'];
    sampler.afterStep(state, missions.elapsed, vehicle);
    if (state === 'failed') return drivenWrong('The run failed');
  }
  if (missions.state !== 'completed') return drivenWrong('The run does not reach the finish');
  return { ok: true, timeMs: Math.round(missions.elapsed * 1000), track: sampler.track, worstError };
}
