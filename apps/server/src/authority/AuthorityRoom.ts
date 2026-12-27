import { ContentFormat } from '@metro/content';
import {
  CarConfigDTO,
  InputBatchDTO,
  InputFrameDTO,
  MAX_GRID_SLOTS,
  PoseDTO,
  raceGridPose,
  SIM_DT,
  SimCarDTO,
} from '@metro/shared';
import { RaycastVehicle, stepDynamicProps } from '@metro/sim/engine/physics';
import { bakedLevel } from '../content/bakedLevels';
import type { CityBake } from '@metro/sim/game/cityBake';
import { CitySim, createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { missionsFromLevel } from '@metro/sim/game/missions';
import { getVehicleArchetype, isKnownVehicleId } from '@metro/sim/game/vehicles';
import { frameInputs, samePose, saveCarState } from '@metro/sim/sim/netCar';
import { PlayerCar } from '@metro/sim/sim/playerCar';

/** Missing inputs are covered by repeating the last one this many steps; then the car waits for its client. */
export const MAX_REPEAT = 6;
/** More queued inputs than this and the car runs two steps a tick until it has caught up. */
export const MAX_BACKLOG = 6;
/** Inputs kept waiting at most (two seconds); a client further ahead than that is not playing fair. */
const MAX_QUEUE = 120;

/** What the server needs of a level to run cars on it. */
export interface AuthorityLevel {
  bake: CityBake;
  /** Where a car may be put from outside physics: mission spawns and their race grid slots. */
  poses: PoseDTO[];
}

export type AuthorityLevelLookup = (levelId: string) => AuthorityLevel | null;

const levelCache = new Map<string, AuthorityLevel | null>();

/** The game's bundled levels, baked once each. */
export const contentAuthorityLevel: AuthorityLevelLookup = (levelId) => {
  if (levelCache.has(levelId)) return levelCache.get(levelId)!;
  const level = GAME_CONTENT.get(ContentFormat.Level, levelId);
  const out = level ? { bake: bakedLevel(level), poses: allowedPoses(missionsFromLevel(level).flatMap((m) => m.stages ?? [m])) } : null;
  levelCache.set(levelId, out);
  return out;
};

export function allowedPoses(missions: ReadonlyArray<{ spawn: PoseDTO }>): PoseDTO[] {
  const out: PoseDTO[] = [];
  for (const m of missions) for (let slot = 0; slot < MAX_GRID_SLOTS; slot++) out.push(raceGridPose(m.spawn, slot));
  return out;
}

const NEUTRAL_FRAME: Omit<InputFrameDTO, 'seq'> = { i: [0, 0, 0, 0], g: 1, m: 0, h: 0 };

/** One player's car as the server runs it, with its own city (props, circuit barriers) like the player's client has. */
class ServerCar {
  public readonly city: CitySim;
  public readonly vehicle: RaycastVehicle;
  public readonly car: PlayerCar;
  /** The car this player drives (empty until its config names a known one). */
  public vehicleId = '';
  private readonly queue = new Map<number, InputFrameDTO>();
  private readonly teleports = new Map<number, PoseDTO>();
  private holdPose: PoseDTO | null = null;
  /** Put on a checked pose yet; until then it is not driven or shown. */
  public placed = false;
  private nextSeq = 0;
  public lastTeleportSeq = -1;
  private last: InputFrameDTO | null = null;
  private missed = 0;
  public ack = -1;
  public ackAt = 0;
  public ghost: 0 | 1 | 2 = 0;
  public hl = false;

  constructor(
    private readonly level: AuthorityLevel,
    public readonly epoch: string,
    public readonly levelId: string,
  ) {
    this.city = createCitySim(level.bake);
    this.vehicle = new RaycastVehicle();
    this.car = new PlayerCar(this.vehicle, this.city);
  }

  public configure(cfg: CarConfigDTO): void {
    if (cfg.vehicleId !== this.vehicleId && isKnownVehicleId(cfg.vehicleId)) {
      this.vehicleId = cfg.vehicleId;
      this.vehicle.applyArchetype(getVehicleArchetype(cfg.vehicleId));
    }
    this.vehicle.weatherGripMultiplier = cfg.grip;
    this.vehicle.difficultyDamageScale = cfg.damageScale;
    this.city.setCircuitMode(cfg.circuit);
  }

  private allowed(pose: PoseDTO): boolean {
    return this.level.poses.some((p) => samePose(p, pose));
  }

  public receive(batch: InputBatchDTO): void {
    this.configure(batch.cfg);
    this.ghost = batch.ghost === 1 ? 1 : batch.ghost === 2 ? 2 : 0;
    this.hl = Boolean(batch.hl);
    this.holdPose = batch.hold && this.allowed(batch.hold) ? batch.hold : null;
    for (const t of batch.teleports) {
      if (t.seq <= this.lastTeleportSeq || !this.allowed(t.pose)) continue;
      if (!this.placed) {
        // The first checked pose places the car; its inputs count from there.
        this.placed = true;
        this.nextSeq = t.seq;
        this.teleports.set(t.seq, t.pose);
        this.car.teleport(t.pose);
      } else if (t.seq < this.nextSeq) {
        // Every copy of it was lost until now: better late than never.
        this.lastTeleportSeq = t.seq;
        this.car.teleport(t.pose);
      } else {
        this.teleports.set(t.seq, t.pose);
      }
    }
    if (!this.placed) return;
    for (const f of batch.frames) {
      if (f.seq >= this.nextSeq && f.seq < this.nextSeq + MAX_QUEUE) this.queue.set(f.seq, f);
    }
  }

  /** Runs this tick's input (or two, to catch up), at server world time `worldTime`. */
  public tick(worldTime: number): void {
    if (!this.placed) return;
    // Waiting after a stall, and inputs came again past a gap nobody will fill: carry on from them.
    if (this.missed >= MAX_REPEAT && !this.queue.has(this.nextSeq) && this.queue.size > 0) {
      this.nextSeq = Math.min(...this.queue.keys());
    }
    const steps = this.queue.size > MAX_BACKLOG ? 2 : 1;
    for (let k = 0; k < steps; k++) {
      let f = this.queue.get(this.nextSeq);
      if (f) {
        this.queue.delete(this.nextSeq);
        this.missed = 0;
        this.last = f;
      } else {
        if (this.missed >= MAX_REPEAT) break;
        this.missed++;
        f = { ...(this.last ?? NEUTRAL_FRAME), seq: this.nextSeq };
      }
      this.run(f, worldTime);
      this.ack = this.nextSeq;
      this.ackAt = worldTime;
      this.nextSeq++;
    }
    for (const seq of this.queue.keys()) if (seq < this.nextSeq) this.queue.delete(seq);
    for (const seq of this.teleports.keys()) if (seq < this.nextSeq) this.teleports.delete(seq);
  }

  private run(f: InputFrameDTO, worldTime: number): void {
    const { car, vehicle, city } = this;
    const tp = this.teleports.get(f.seq);
    if (tp) {
      car.teleport(tp);
      this.lastTeleportSeq = f.seq;
    }
    if (f.h && this.holdPose) {
      if (!car.held || !samePose(car.held, this.holdPose, 0.01)) car.holdAt(this.holdPose);
    } else if (car.held) {
      car.holdAt(null);
    }
    vehicle.manualGear = f.g;
    vehicle.transmissionMode = f.m ? 'manual' : 'auto';
    city.updateDynamicWorld(worldTime);
    car.step(frameInputs(f), SIM_DT);
    car.takeTeleport();
    stepDynamicProps(city.props, city.halfExtent, SIM_DT);
    city.propGrid.rebuild();
  }
}

/**
 * The cars of one room when the server runs the physics. The hub feeds it
 * each client's input batches, calls `tick` 60 times a second and sends
 * `states()` to the room 20 times a second.
 */
export class AuthorityRoom {
  private readonly cars = new Map<string, ServerCar>();
  /** Seconds of world time since the room started: the drawbridge and the train run on it. */
  public worldTime = 0;

  constructor(private readonly levels: AuthorityLevelLookup = contentAuthorityLevel) {}

  public get carCount(): number {
    return this.cars.size;
  }

  public receive(peerId: string, batch: InputBatchDTO): void {
    let sc = this.cars.get(peerId);
    if (!sc || sc.epoch !== batch.epoch || sc.levelId !== batch.cfg.levelId) {
      const level = this.levels(batch.cfg.levelId);
      if (!level) return;
      sc = new ServerCar(level, batch.epoch, batch.cfg.levelId);
      this.cars.set(peerId, sc);
    }
    sc.receive(batch);
  }

  public remove(peerId: string): void {
    this.cars.delete(peerId);
  }

  /** One fixed step of every car. */
  public tick(): void {
    this.worldTime += SIM_DT;
    for (const sc of this.cars.values()) sc.tick(this.worldTime);
  }

  /** Every placed car's latest state, for `sim:state`. */
  public states(): SimCarDTO[] {
    const out: SimCarDTO[] = [];
    for (const [peerId, sc] of this.cars) {
      if (!sc.placed) continue;
      out.push({
        peerId,
        ack: sc.ack,
        at: sc.ackAt,
        tp: sc.lastTeleportSeq,
        s: saveCarState(sc.car),
        kmh: Math.round(Math.abs(sc.vehicle.forwardSpeedMs) * 3.6),
        drift: sc.vehicle.isDrifting,
        ghost: sc.ghost,
        hl: sc.hl,
        ...(sc.vehicleId ? { vehicleId: sc.vehicleId } : {}),
      });
    }
    return out;
  }

  /** Where a player's car is on the ground, for the race referee. */
  public position(peerId: string): { x: number; z: number } | null {
    const sc = this.cars.get(peerId);
    return sc?.placed ? { x: sc.vehicle.position.x, z: sc.vehicle.position.z } : null;
  }

  /** The car itself, for tests. */
  public carOf(peerId: string): PlayerCar | null {
    return this.cars.get(peerId)?.car ?? null;
  }
}
