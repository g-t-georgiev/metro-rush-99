import { CarNetStateDTO, DRIVE_RULES, KEYFRAME_STEPS, MAX_RUN_STEPS, pushRunInputs, RunDifficulty, RunRecordingDTO } from '@metro/shared';
import { GhostSampler } from '@metro/sim/sim/ghostReplay';
import { quantizeInputs, saveCarState } from '@metro/sim/sim/netCar';
import type { Simulation } from '@metro/sim/sim/Simulation';

export type RecorderState = 'recording' | 'finished' | 'aborted';

/**
 * Records a time trial as the server will check it (see `ghost.ts` in
 * @metro/shared): each step's inputs, rounded as they go on the wire and
 * driven rounded here too, and the car's full state once a second. Starts
 * on the step after the mission start and ends with the mission: won, it
 * gives the recording; lost, reset or too long, it gives nothing.
 */
export class RunRecorder {
  public state: RecorderState = 'recording';
  /** Why the run was given up, when it was. */
  public abortReason = '';
  private readonly inputs: number[] = [];
  private readonly keyframes: CarNetStateDTO[] = [];
  private steps = 0;
  private worldTime = 0;
  private recording: RunRecordingDTO | null = null;
  /** The run's own ghost, as the server would make it. */
  public readonly ghost = new GhostSampler();

  constructor(
    private readonly sim: Simulation,
    private readonly run: { levelId: string; missionId: string; difficulty: RunDifficulty; vehicleId: string; grip: number },
  ) {
    // The mission start's teleport is the start, not a reset.
    sim.car.takeTeleport();
    sim.onBeforePhysics = () => this.beforePhysics();
  }

  public dispose(): void {
    this.sim.onBeforePhysics = null;
  }

  /** The finished run, once the mission is won. */
  public get result(): RunRecordingDTO | null {
    return this.recording;
  }

  /** Call after every `Simulation.step` while recording. */
  public afterStep(): void {
    if (this.state !== 'recording' || this.steps === 0) return;
    if (this.steps % KEYFRAME_STEPS === 0) this.keyframes.push(saveCarState(this.sim.car));
    const status = this.sim.missions.state;
    this.ghost.afterStep(status, this.sim.missions.elapsed, this.sim.vehicle);
    if (status === 'completed') {
      this.state = 'finished';
      this.recording = {
        v: 1,
        rules: DRIVE_RULES,
        ...this.run,
        worldTime: this.worldTime,
        inputs: this.inputs.slice(),
        keyframes: this.keyframes.slice(),
        timeMs: Math.round(this.sim.missions.elapsed * 1000),
      };
      this.dispose();
    } else if (status === 'failed') {
      this.abort('The run failed');
    } else if (this.steps >= MAX_RUN_STEPS) {
      this.abort('The run went on too long');
    }
  }

  public abort(reason: string): void {
    if (this.state !== 'recording') return;
    this.state = 'aborted';
    this.abortReason = reason;
    this.dispose();
  }

  private beforePhysics(): void {
    const { sim } = this;
    if (sim.car.takeTeleport()) {
      this.abort('The car was reset');
      return;
    }
    const inputs = quantizeInputs(sim.playerInput);
    sim.setPlayerInput(inputs);
    if (this.steps === 0) this.worldTime = sim.elapsedTime;
    this.steps++;
    pushRunInputs(this.inputs, {
      ...inputs,
      manual: sim.vehicle.transmissionMode === 'manual',
      gear: sim.vehicle.manualGear,
    });
  }
}
