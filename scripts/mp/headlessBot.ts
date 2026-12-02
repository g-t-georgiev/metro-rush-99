import { ContentFormat, createRng } from '@metro/content';
import type { WsClientMessage, WsServerMessage } from '@metro/shared';
import { quat, vec3 } from '../../src/engine/math';
import { GAME_CONTENT } from '../../src/game/content/catalog';
import { Simulation } from '../../src/sim/Simulation';
import { RoadWanderer } from './autopilot';

const DT = 1 / 60;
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
}

/**
 * A driver with no browser: runs its own `Simulation` in Bun, wanders the
 * roads, and talks to the game server like a browser client does (join the
 * room, send its car state 20 times a second). `bun run dev:mp --bots N`
 * starts these so a single screen still shows other cars moving.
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

  constructor(private readonly options: HeadlessBotOptions) {
    const level = GAME_CONTENT.get(ContentFormat.Level, options.levelId);
    if (!level) throw new Error(`Unknown level "${options.levelId}"`);
    this.sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const rng = createRng(options.seed);
    this.wanderer = new RoadWanderer(this.sim.city.roadGraph, rng);
    // Spread bots over the city's missions so they do not all start on one spot.
    const missions = this.sim.missions.list();
    this.sim.startMission(missions[options.seed % missions.length].id);
  }

  public start(): void {
    const ws = new WebSocket(this.options.url);
    this.socket = ws;
    ws.onopen = () => {
      this.send({ type: 'room:join', roomId: this.options.roomId, name: this.options.name, color: this.options.color });
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as WsServerMessage;
      if (msg.type === 'room:welcome') this.peerId = msg.peerId;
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
    this.sendAccum += steps * DT;
    if (this.sendAccum >= 1 / SEND_HZ) {
      this.sendAccum = 0;
      this.sendState();
    }
  }

  /** One fixed step of driving. Exposed for tests through `sim`. */
  public drive(dt: number): void {
    const v = this.sim.vehicle;
    quat.getForward(this.forward, v.rotation);
    const { inputs, stuck } = this.wanderer.update(
      v.position.x,
      v.position.z,
      this.forward.x,
      this.forward.z,
      v.forwardSpeedMs,
      dt,
    );
    // Stuck or wrecked: back to the start, as a player would press reset.
    if (stuck || v.health <= 0) this.sim.resetVehicle();
    this.sim.setPlayerInput(inputs);
    this.sim.step(dt);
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
