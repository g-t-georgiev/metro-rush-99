import { ContentFormat, createRng } from '@metro/content';
import { raceGridPose, RaceStateDTO, SimStateDecoder, WsClientMessage, WsServerMessage } from '@metro/shared';
import { quat, vec3 } from '@metro/sim/engine/math';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { PredictedCar } from '@metro/sim/sim/predictedCar';
import { Simulation } from '@metro/sim/sim/Simulation';
import { crossesWater } from '@metro/sim/ecs/aiSystems';
import { AiDriveInputs, AiDriveTarget, AiLookAhead, backOutInputs, driveToward } from '@metro/sim/sim/aiDriver';
import { RoadWanderer } from './autopilot';

const DT = 1 / 60;
/** A cop closer than this to the robber drives straight at it rather than along the roads. */
const CHASE_DIRECT_M = 35;
/** A cop plans a new road route once the robber is this far from the last one's goal. */
const CHASE_REPLAN_M = 15;
/** Bots keep to about 100 km/h on the roads, and push on to 145 km/h closing in on the robber. */
const CRUISE_SPEED_MS = 28;
const CHASE_SPEED_MS = 40;
/** How long a pinned bot holds the brake to back out: the stop, the pause before reverse, then reversing. */
const BACK_OUT_SEC = 2;
/** Pinned this many times within the window, the bot is trapped and resets. */
const STUCK_RESETS_AFTER = 4;
const STUCK_WINDOW_SEC = 30;
/** Car states per second, as the browser client sends them (`NetworkSyncSystem`). */
const SEND_HZ = 20;

export interface HeadlessBotOptions {
  /** `ws://host:port/ws` */
  url: string;
  roomId: string;
  name: string;
  color: [number, number, number];
  levelId: string;
  seed: number;
  /** Pick this mission as the room's race on joining (so bots can race with no one at a browser). */
  selectRace?: string;
  /** Pick cops and robbers as the room's game on joining (from the level's free-roam mission). */
  selectPursuit?: boolean;
}

/**
 * A driver with no browser: runs its own `Simulation` in Bun, wanders the
 * roads, and talks to the game server like a browser client does (join the
 * room, send its car state 20 times a second). `bun run dev:mp --bots N`
 * starts these so a single screen still shows other cars moving. In the
 * room's online race it says ready as soon as a race on its level is picked,
 * lines up on its grid slot and drives the checkpoints.
 */
export class HeadlessBot {
  public readonly sim: Simulation;
  private readonly wanderer: RoadWanderer;
  private socket: WebSocket | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTick = 0;
  private sendAccum = 0;
  private seq = 0;
  private readonly forward = vec3.create();
  public peerId: string | null = null;
  public sent = 0;
  /** The room's race as the server last sent it. */
  public race: RaceStateDTO | null = null;
  /** Racing: on the grid or past GO in the current race. */
  private inRace = false;
  /** Seconds left of backing out after getting stuck (a reset would be a teleport). */
  private reverseFor = 0;
  /** When (on `clock`) the bot last got pinned, within the last STUCK_WINDOW_SEC. */
  private stuckTimes: number[] = [];
  private clock = 0;
  private readonly inputs: AiDriveInputs = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  private readonly target: AiDriveTarget = { x: 0, z: 0, speed: 0, next: null, cornerAccel: 8 };
  private readonly eyes = new AiLookAhead();
  /** Next checkpoint and lap of the online race, counted as the server does. */
  private raceCp = 0;
  private raceLap = 1;
  /** The car predicted from its inputs, when the server runs the cars; null when this bot runs its own. */
  public prediction: PredictedCar | null = null;
  private readonly simDecoder = new SimStateDecoder();
  /** Where the other cars in the room were last seen. */
  private readonly others = new Map<string, { x: number; z: number }>();
  /** A cop's road-route goal: the robber's position, moved on only once the robber is well away from it. */
  private chaseGoal: { x: number; z: number } | null = null;

  constructor(private readonly options: HeadlessBotOptions) {
    const level = GAME_CONTENT.get(ContentFormat.Level, options.levelId);
    if (!level) throw new Error(`Unknown level "${options.levelId}"`);
    this.sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    // The bot's own traffic, cops and rivals exist only in its head: nobody else sees them,
    // so they must not shove it about (the others saw it jink and stop for no reason).
    this.sim.agentCollisions = false;
    this.sim.traffic.density = 0;
    this.sim.police.enabled = false;
    this.sim.rivals.enabled = false;
    const rng = createRng(options.seed);
    this.wanderer = new RoadWanderer(this.sim.city.roadGraph, rng);
    // Spread bots over the city's mission starts so they do not all start on one spot.
    // Not a circuit's: its barriers would close streets that nobody else in the room sees closed.
    const all = this.sim.missions.list();
    const missions = all.filter((m) => m.kind !== 'circuit');
    const pick = missions.length > 0 ? missions : all;
    this.sim.startMission(pick[options.seed % pick.length].id);
  }

  public start(): void {
    const ws = new WebSocket(this.options.url);
    this.socket = ws;
    ws.onopen = () => {
      this.send({ type: 'room:join', roomId: this.options.roomId, name: this.options.name, color: this.options.color });
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as WsServerMessage;
      if (msg.type === 'room:welcome') {
        this.peerId = msg.peerId;
        this.setServerAuthority(msg.authority === 'server');
        this.simDecoder.reset();
        if (this.options.selectPursuit) {
          const venue = this.sim.missions.list().find((m) => m.kind === 'cruise') ?? this.sim.missions.list()[0];
          this.send({ type: 'race:select', levelId: this.options.levelId, missionId: venue.id, mode: 'pursuit' });
        } else if (this.options.selectRace) {
          this.send({ type: 'race:select', levelId: this.options.levelId, missionId: this.options.selectRace });
        }
      }
      if (msg.type === 'race:state') this.onRace(msg.race);
      if (msg.type === 'ws:state') {
        const { peerId, position } = msg.snapshot;
        this.others.set(peerId, { x: position.x, z: position.z });
      }
      if (msg.type === 'sim:state') {
        const cars = this.simDecoder.decode(msg.state) ?? [];
        for (const c of cars) {
          if (c.peerId === this.peerId) this.prediction?.onServerState(c);
          else this.others.set(c.peerId, { x: c.s.position[0], z: c.s.position[2] });
        }
      }
    };
    ws.onclose = () => this.stop();
    this.lastTick = performance.now();
    this.timer = setInterval(() => this.tick(), 1000 / SEND_HZ);
  }

  public stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) this.socket.close();
    this.socket = null;
  }

  /** Simulates the real time since the last tick, then sends the car's state. */
  private tick(): void {
    const now = performance.now();
    const steps = Math.min(30, Math.round((now - this.lastTick) / 1000 / DT));
    this.lastTick += (steps * DT) * 1000;
    for (let i = 0; i < steps; i++) this.drive(DT);
    if (this.prediction) {
      const batch = this.prediction.takeBatch();
      if (batch && this.peerId) {
        this.send({ type: 'input:frames', roomId: this.options.roomId, batch, simAck: this.simDecoder.latest });
      }
      return;
    }
    this.sendAccum += steps * DT;
    if (this.sendAccum >= 1 / SEND_HZ) {
      this.sendAccum = 0;
      this.sendState();
    }
  }

  /** Follows the server's race: ready in the lobby, grid at the countdown, go at GO. */
  public onRace(race: RaceStateDTO): void {
    this.race = race;
    const me = race.racers.find((r) => r.peerId === this.peerId);
    const onMyLevel = race.levelId === this.options.levelId && race.missionId !== null;
    if (race.phase === 'lobby') {
      this.sim.holdAt(null);
      this.inRace = false;
      if (me && !me.ready && onMyLevel) this.send({ type: 'race:ready', ready: true, levelId: this.options.levelId });
    } else if (race.phase === 'countdown' && me && me.slot >= 0 && onMyLevel && !this.inRace) {
      const mission = this.sim.startMission(race.missionId!);
      this.sim.holdAt(raceGridPose(mission.spawn, me.slot));
      this.inRace = true;
      this.raceCp = 0;
      this.raceLap = 1;
    } else if (race.phase !== 'countdown') {
      // A cop waits out the robber's head start on the grid.
      const waiting = race.phase === 'racing' && me?.role === 'cop' && race.copsInMs > 0;
      if (!waiting) this.sim.holdAt(null);
      if (race.phase === 'results') this.inRace = false;
    }
  }

  /** One fixed step of driving. Exposed for tests through `sim`. */
  public drive(dt: number): void {
    const v = this.sim.vehicle;
    quat.getForward(this.forward, v.rotation);
    const racing = this.inRace && this.race?.phase === 'racing';
    const pursuit = racing && this.race?.mode === 'pursuit';
    const quarry = pursuit ? this.robberToChase() : null;
    // A robber just roams; a cop follows the roads to the robber, and drives straight at it once close.
    const target = pursuit ? this.chaseGoalFor(quarry) : racing ? this.nextCheckpoint() : null;
    const wandered = this.wanderer.update(
      v.position.x,
      v.position.z,
      this.forward.x,
      this.forward.z,
      v.grindsOnWall ? 0 : v.forwardSpeedMs,
      dt,
      target ? { x: target.x, z: target.z } : null,
    );
    const { stuck } = wandered;
    // Drive it as the AI cars are driven (src/sim/aiDriver.ts): the car's own physics, slowing
    // for the corner after the next one, swerving round posts and walls.
    let wp = wandered.waypoint;
    let after = wandered.after;
    let speed = CRUISE_SPEED_MS;
    if (
      quarry &&
      Math.hypot(quarry.x - v.position.x, quarry.z - v.position.z) < CHASE_DIRECT_M &&
      !crossesWater(this.sim.city, v.position.x, v.position.z, quarry.x, quarry.z)
    ) {
      wp = quarry;
      after = null;
      speed = CHASE_SPEED_MS;
    }
    if (stuck) {
      // Pinned (nose in a wall, wedged on a post): back out the way a player would.
      // A reset puts the car somewhere else in an instant, which the others see as a pop.
      this.stuckTimes = this.stuckTimes.filter((t) => this.clock - t < STUCK_WINDOW_SEC);
      this.stuckTimes.push(this.clock);
      this.reverseFor = BACK_OUT_SEC;
      // Truly trapped (on its roof, boxed in) after several tries: then, and only then, reset.
      if (this.stuckTimes.length >= STUCK_RESETS_AFTER && !pursuit) {
        this.stuckTimes = [];
        this.reverseFor = 0;
        this.sim.resetVehicle();
      }
    }
    this.clock += dt;
    const inputs = this.inputs;
    if (this.reverseFor > 0) {
      this.reverseFor -= dt;
      backOutInputs(v, wp.x, wp.z, inputs);
    } else {
      this.target.x = wp.x;
      this.target.z = wp.z;
      this.target.speed = speed;
      this.target.next = after;
      driveToward(v, this.target, inputs);
      this.eyes.apply(v, this.sim.city.spatialGrid, wp.x, wp.z, inputs);
    }
    this.sim.setPlayerInput(inputs);
    if (this.prediction) this.prediction.step(dt);
    else this.sim.step(dt);
  }

  /** Sends inputs and predicts the car (server-run cars), or runs it and sends its state. */
  public setServerAuthority(on: boolean): void {
    if (on && !this.prediction) {
      this.prediction = new PredictedCar(this.sim, () => ({
        levelId: this.options.levelId,
        vehicleId: this.sim.vehicle.config.archetypeId,
        grip: this.sim.vehicle.weatherGripMultiplier,
        damageScale: this.sim.vehicle.difficultyDamageScale,
        circuit: this.sim.city.circuitActive,
      }));
    } else if (!on && this.prediction) {
      this.prediction.dispose();
      this.prediction = null;
    }
  }

  /** As a cop: where the robber was last seen; null as the robber, or when it has not been seen yet. */
  private robberToChase(): { x: number; z: number } | null {
    const me = this.race?.racers.find((r) => r.peerId === this.peerId);
    const robber = this.race?.racers.find((r) => r.role === 'robber');
    if (me?.role !== 'cop' || !robber) return null;
    return this.others.get(robber.peerId) ?? null;
  }

  /** The road-route goal for chasing `quarry`, replanned only when the robber has moved well away from it. */
  private chaseGoalFor(quarry: { x: number; z: number } | null): { x: number; z: number } | null {
    if (!quarry) return (this.chaseGoal = null);
    if (!this.chaseGoal || Math.hypot(quarry.x - this.chaseGoal.x, quarry.z - this.chaseGoal.z) > CHASE_REPLAN_M) {
      this.chaseGoal = { ...quarry };
    }
    return this.chaseGoal;
  }

  /**
   * The checkpoint to drive to, by the race's own count rather than the local
   * mission's, which stops at its time limit while the online race goes on.
   */
  private nextCheckpoint(): { x: number; z: number } | null {
    const { checkpoints, laps } = this.sim.missions.getCurrentMission();
    const v = this.sim.vehicle.position;
    let cp = checkpoints[this.raceCp];
    if (cp && Math.hypot(cp.x - v.x, cp.z - v.z) <= cp.radius * 0.8) {
      this.raceCp++;
      if (this.raceCp >= checkpoints.length && this.raceLap < (laps ?? 1)) {
        this.raceLap++;
        this.raceCp = 0;
      }
      cp = checkpoints[this.raceCp];
    }
    return cp ?? null;
  }

  private sendState(): void {
    if (!this.peerId) return;
    const v = this.sim.vehicle;
    this.send({
      type: 'ws:state',
      roomId: this.options.roomId,
      snapshot: {
        name: this.options.name,
        color: this.options.color,
        position: { x: v.position.x, y: v.position.y, z: v.position.z },
        rotation: { x: v.rotation.x, y: v.rotation.y, z: v.rotation.z, w: v.rotation.w },
        velocity: { x: v.velocity.x, y: v.velocity.y, z: v.velocity.z },
        speedKmh: Math.round(Math.abs(v.forwardSpeedMs) * 3.6),
        isDrifting: v.isDrifting,
        propsSmashed: v.propsSmashed,
        seq: ++this.seq,
        timestamp: Date.now(),
      },
    });
    this.sent++;
  }

  private send(msg: WsClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(msg));
  }
}
