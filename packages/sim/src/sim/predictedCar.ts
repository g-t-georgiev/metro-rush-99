import { CarConfigDTO, CarNetStateDTO, InputBatchDTO, INPUT_REDUNDANCY, SIM_DT, SimCarDTO } from '@metro/shared';
import type { DriveInputs } from '../engine/input/types';
import { carStateError, loadCarState, quantizeInputs, saveCarState } from './netCar';
import type { CarPose } from './playerCar';
import type { Simulation, SimulationStepEvents } from './Simulation';

/** Below this the prediction counts as right: no correction. */
export const CORRECTION_THRESHOLD = 0.02;
/** The server's clock and ours may differ by this much before ours is set to it. */
const CLOCK_SNAP_S = 0.1;
/** Steps kept for replay (4 s); beyond that the server is not answering and old steps are useless. */
const MAX_HISTORY = 240;

interface Frame {
  seq: number;
  inputs: DriveInputs;
  gear: number;
  manual: boolean;
  /** Where the car was held during the step, if it was. */
  hold: CarPose | null;
  /** A reset or mission start just before the step. */
  teleport: CarPose | null;
  /** The world time the step ran at (drawbridge, train). */
  worldTime: number;
  /** The car's state after the step, as predicted. */
  post: CarNetStateDTO | null;
}

export interface PredictionStats {
  /** Server states that disagreed with the prediction. */
  corrections: number;
  /** How far off the last compared prediction was (see `carStateError`). */
  lastError: number;
  /** Steps the server has not acknowledged yet. */
  pending: number;
  /** Steps replayed after corrections, in all. */
  replayed: number;
}

/**
 * The player's car when the server runs the physics. Each step is driven at
 * once from the player's inputs, as offline, and remembered with its inputs.
 * The inputs go to the server in batches (`takeBatch`). When the server's
 * state for an acknowledged step differs from what was predicted for it, the
 * car is put on the server's state and the steps since are driven again.
 */
export class PredictedCar {
  public readonly epoch = Math.random().toString(36).slice(2, 12);
  public readonly stats: PredictionStats = { corrections: 0, lastError: 0, pending: 0, replayed: 0 };
  private seq = 0;
  private frames: Frame[] = [];
  private current: Frame | null = null;
  private lastAck = -1;
  /** Teleports until the server says it has applied them: sent with every batch, as losing one would strand the car. */
  private pendingTeleports: Array<{ seq: number; pose: CarPose }> = [];

  constructor(
    private readonly sim: Simulation,
    private readonly config: () => CarConfigDTO,
    private readonly visualState: () => { ghost: 0 | 1 | 2; hl: 0 | 1 } = () => ({ ghost: 0, hl: 0 }),
  ) {
    sim.onBeforePhysics = () => this.beforePhysics();
    // The server has no traffic or pedestrians: a bump from one here would only be undone.
    sim.agentCollisions = false;
    // The server places a car only on a spawn or grid slot it can check: start from one.
    sim.resetVehicle();
  }

  public dispose(): void {
    this.sim.onBeforePhysics = null;
    this.sim.agentCollisions = true;
  }

  /** One fixed step, remembered for replay. Use instead of `Simulation.step`. */
  public step(dt: number): SimulationStepEvents {
    const events = this.sim.step(dt);
    const f = this.current;
    this.current = null;
    if (f) {
      f.post = saveCarState(this.sim.car);
      this.frames.push(f);
      if (this.frames.length > MAX_HISTORY) this.frames.shift();
      this.stats.pending = this.frames.length;
    }
    return events;
  }

  /** The newest inputs and unacknowledged teleports, for `input:frames`; null before the first step. */
  public takeBatch(overrideGhost?: 0 | 1 | 2): InputBatchDTO | null {
    if (this.frames.length === 0) return null;
    const last = this.frames[this.frames.length - 1];
    const vs = this.visualState();
    return {
      epoch: this.epoch,
      cfg: this.config(),
      frames: this.frames.slice(-INPUT_REDUNDANCY).map((f) => ({
        seq: f.seq,
        i: [f.inputs.throttle, f.inputs.brake, f.inputs.steer, f.inputs.handbrake ? 1 : 0],
        g: f.gear,
        m: f.manual ? 1 : 0,
        h: f.hold ? 1 : 0,
      })),
      teleports: this.pendingTeleports.slice(-4),
      hold: last.hold,
      ghost: overrideGhost ?? vs.ghost,
      hl: vs.hl,
    };
  }

  /** The server's state of this car: forget what it acknowledges, and correct the car if it was predicted wrong. */
  public onServerState(car: SimCarDTO): void {
    // States can arrive out of order; one that acknowledges nothing new says nothing new.
    if (car.ack <= this.lastAck) return;
    this.lastAck = car.ack;
    this.pendingTeleports = this.pendingTeleports.filter((t) => t.seq > car.tp);
    const acked = this.frames.find((f) => f.seq === car.ack) ?? null;
    if (acked) {
      const offset = car.at - acked.worldTime;
      if (Math.abs(offset) > CLOCK_SNAP_S) this.shiftClock(offset);
    }
    const rest = this.frames.filter((f) => f.seq > car.ack);
    this.frames = rest;
    this.stats.pending = rest.length;
    const error = acked?.post ? carStateError(acked.post, car.s) : Infinity;
    this.stats.lastError = Number.isFinite(error) ? error : this.stats.lastError;
    if (error <= CORRECTION_THRESHOLD) return;

    this.stats.corrections++;
    const drawn = this.sim.drawnPose();
    loadCarState(this.sim.car, car.s);
    this.replay(rest);
    this.sim.smoothCorrection(drawn);
  }

  /** Drives `frames` again from the car's current state, as they were driven the first time. */
  private replay(frames: readonly Frame[]): void {
    const { car, city } = this.sim;
    const v = car.vehicle;
    for (const f of frames) {
      if (f.teleport) car.teleport(f.teleport);
      if (f.hold && !car.held) car.holdAt(f.hold);
      else if (!f.hold && car.held) car.holdAt(null);
      v.manualGear = f.gear;
      v.transmissionMode = f.manual ? 'manual' : 'auto';
      city.updateDynamicWorld(f.worldTime);
      car.step(f.inputs, SIM_DT);
      f.post = saveCarState(car);
    }
    // Replayed teleports are not new ones to send.
    car.takeTeleport();
    city.updateDynamicWorld(this.sim.elapsedTime);
    this.stats.replayed += frames.length;
  }

  /** Moves our world clock onto the server's, so the drawbridge and the train are where the server has them. */
  private shiftClock(offset: number): void {
    this.sim.elapsedTime += offset;
    for (const f of this.frames) f.worldTime += offset;
  }

  /** Records the step about to run: its inputs (as the server will get them), any teleport, the hold. */
  private beforePhysics(): void {
    const { sim } = this;
    const inputs = quantizeInputs(sim.playerInput);
    sim.setPlayerInput(inputs);
    const held = sim.car.held;
    const teleport = sim.car.takeTeleport();
    if (teleport) this.pendingTeleports.push({ seq: this.seq + 1, pose: teleport });
    this.current = {
      seq: ++this.seq,
      inputs,
      gear: sim.vehicle.manualGear,
      manual: sim.vehicle.transmissionMode === 'manual',
      hold: held ? { ...held } : null,
      teleport,
      worldTime: sim.elapsedTime,
      post: null,
    };
  }
}
