import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import {
  isFiniteNumber,
  isValidColorTuple,
  MAX_GRID_SLOTS,
  NetAuthority,
  NetConditions,
  parseInputBatch,
  PeerVehicleSnapshot,
  RaceRecordDTO,
  RoomPeerInfo,
  sanitizeCallsign,
  sanitizeRoomId,
  SimStateEncoder,
  SIM_HZ,
  SIM_STATE_HZ,
  WsClientMessage,
  WsServerMessage,
} from '@metro/shared';
import { WebSocket, WebSocketServer } from 'ws';
import { AuthorityLevelLookup, AuthorityRoom, contentAuthorityLevel } from './authority/AuthorityRoom';
import { isConditioned, LinkConditioner, LinkConditionerDeps, NO_CONDITIONS } from './linkConditioner';
import { RaceRoom } from './race/RaceRoom';
import { contentRaceTrack, RaceTrackLookup } from './race/raceTrack';
import { contentDuelFinish, type DuelFinishLookup } from './race/duelFinish';
import { DuelRoom } from './race/DuelRoom';
import { RACER_TUNING } from '@metro/sim/game/content/racerTuning';
import { quat, vec3 } from '@metro/sim/engine/math';

/** Car states are sent many times a second and the next one replaces a lost one: they may be dropped. */
function isUnreliable(type: string): boolean {
  return type === 'ws:state' || type === 'input:frames' || type === 'sim:state';
}

/** Fixed steps one tick of the server's timer may run at most, after a stall (a quarter second). */
const MAX_STEPS_PER_TICK = 15;

/**
 * What one server takes on before it turns people away (roadmap 3.8). A
 * full server closes new sockets with 1013 (try again later); a full room
 * answers `room:refused` and the player stays where they were.
 */
export interface HubLimits {
  /** Open sockets in all. */
  maxConnections: number;
  /** Open sockets from one address. */
  maxConnectionsPerIp: number;
  /** Rooms with anyone in them. */
  maxRooms: number;
  /** Players in one room: the size of a race grid. */
  maxPeersPerRoom: number;
  /** Messages a socket may send a second on average (cars send 20-30), and the burst above that. */
  messagesPerSecond: number;
  messageBurst: number;
  /** Seconds between keep-alive pings; a socket that has not answered the last one is dropped. */
  heartbeatSec: number;
  /** Server-side spatial relevancy bubble radius in metres. */
  relevancyRadiusM: number;
  /** Despawn hysteresis added beyond relevancyRadiusM for peers already in the bubble. */
  relevancyHysteresisM: number;
  /** Maximum remote peers streamed per recipient inside the local bubble (8–12). */
  relevancyLimit: number;
}

export const DEFAULT_HUB_LIMITS: HubLimits = {
  maxConnections: 200,
  maxConnectionsPerIp: 8,
  maxRooms: 50,
  maxPeersPerRoom: MAX_GRID_SLOTS,
  messagesPerSecond: 90,
  messageBurst: 180,
  heartbeatSec: 30,
  relevancyRadiusM: 480,
  relevancyHysteresisM: 65,
  relevancyLimit: 10,
};

/** A socket over its message budget this many times in a row is closed (1008). */
const MAX_OVER_BUDGET = 200;

export interface RelevancyCandidate {
  peerId: string;
  x: number;
  z: number;
  vx: number;
  vz: number;
  /** Always keep active race/pursuit participants and peers without a snapshot yet. */
  pinned: boolean;
}

/**
 * Picks up to `limit` (typically 8–12) nearest remote peers within the
 * spatial relevancy bubble (`radiusM`, expanded by `hysteresisM` if already visible).
 * Pinned peers (active racers/pursuit players or fresh joins) are always retained.
 */
export function selectRelevantPeersFor(
  recipient: { x: number; z: number; vx: number; vz: number } | null,
  candidates: readonly RelevancyCandidate[],
  previous: ReadonlySet<string>,
  options: { radiusM: number; hysteresisM: number; limit: number },
): Set<string> {
  const out = new Set<string>();
  if (candidates.length === 0 || options.limit <= 0) return out;
  const rx = recipient ? recipient.x + recipient.vx * 0.25 : 0;
  const rz = recipient ? recipient.z + recipient.vz * 0.25 : 0;

  const scored: Array<{ peerId: string; distSq: number; pinned: boolean }> = [];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (c.pinned || !recipient) {
      out.add(c.peerId);
      continue;
    }
    const cx = c.x + c.vx * 0.25;
    const cz = c.z + c.vz * 0.25;
    const dx = cx - rx;
    const dz = cz - rz;
    const distSq = dx * dx + dz * dz;
    const maxR = options.radiusM + (previous.has(c.peerId) ? options.hysteresisM : 0);
    if (distSq <= maxR * maxR) {
      scored.push({ peerId: c.peerId, distSq, pinned: false });
    }
  }
  scored.sort((a, b) => a.distSq - b.distSq);
  for (let i = 0; i < scored.length && out.size < options.limit; i++) {
    out.add(scored[i].peerId);
  }
  return out;
}

interface ClientSession {
  peerId: string;
  socket: WebSocket;
  roomId: string | null;
  info: RoomPeerInfo | null;
  lastSnapshot: PeerVehicleSnapshot | null;
  /** Current set of remote peer IDs inside this recipient's relevancy bubble. */
  relevantPeers: Set<string>;
  /** Client to server, and server to client. */
  inbound: LinkConditioner;
  outbound: LinkConditioner;
  closed: boolean;
  /** The address it came from, for the per-address limit. */
  ip: string;
  /** Message budget: tokens refill at `messagesPerSecond`, one per message. */
  tokens: number;
  tokensAt: number;
  overBudget: number;
  /** Answered the last keep-alive ping. */
  alive: boolean;
  /** Server-run cars: each client gets states as changes from the last it acknowledged. */
  simEncoder: SimStateEncoder;
}

export interface RealtimeHubOptions {
  /** Simulated latency, jitter and loss on every link (`bun run dev:mp`). None by default. */
  netConditions?: NetConditions;
  /** For tests: a seeded random source and fake clock. */
  conditionerDeps?: LinkConditionerDeps;
  /** Where races find their missions; the game's bundled levels by default. */
  raceTracks?: RaceTrackLookup;
  /** Where two players who met on the road race to (the level's own streets when absent). */
  duelFinish?: DuelFinishLookup;
  /** Called once per finished race, e.g. to save it. */
  onRaceFinished?: (record: RaceRecordDTO) => void;
  /** Server clock for races; `Date.now` by default. */
  now?: () => number;
  /** How often running races are moved on by the clock (countdown, cut-offs). */
  raceTickMs?: number;
  /**
   * 'server' runs every car's physics here from the players' inputs and sends
   * the results back (`netsim.ts`); 'client' (the default) relays the states
   * each client sends.
   */
  authority?: NetAuthority;
  /** Levels the server runs cars on, when it does; the game's bundled levels by default. */
  authorityLevels?: AuthorityLevelLookup;
  /** For tests: no timer; call `stepAuthority` instead. */
  manualAuthorityClock?: boolean;
  /** Capacity limits; `DEFAULT_HUB_LIMITS` for any left out. */
  limits?: Partial<HubLimits>;
  /**
   * Take the client's address from `X-Forwarded-For` (first entry) or
   * `Fly-Client-IP`: only behind a proxy that sets them, as a host's does.
   */
  trustProxy?: boolean;
}

interface RoomState {
  roomId: string;
  /** The level the room plays, set by the first player who names one; null until then. */
  levelId: string | null;
  peers: Map<string, ClientSession>;
  race: RaceRoom;
  /** Races between two of its players who met on the road. */
  duels: DuelRoom;
  /** The race changed since it was last sent to the room. */
  raceDirty: boolean;
  /** The room's cars, when the server runs them. */
  sim: AuthorityRoom | null;
}

const forward = vec3.create();

/** Tells the room's duels where a car is and which way it faces. */
function duelCarState(room: RoomState, peerId: string, at: PeerVehicleSnapshot['position'], rotation: PeerVehicleSnapshot['rotation'], ghosted: boolean, now: number): void {
  quat.getForward(forward, rotation);
  room.duels.carState(peerId, { x: at.x, z: at.z, fwdX: forward.x, fwdZ: forward.z, ghosted }, now);
}

/** A level id as content names them; null for anything else. */
function sanitizeLevelId(value: unknown): string | null {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value) ? value : null;
}

/** A room plays one level: picks and cars for any other are turned away. */
function onRoomLevel(room: RoomState, levelId: string): boolean {
  return room.levelId === null || room.levelId === levelId;
}

function isValidVec3(v: unknown): v is { x: number; y: number; z: number } {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return isFiniteNumber(o.x) && isFiniteNumber(o.y) && isFiniteNumber(o.z);
}

function isValidQuat(q: unknown): q is { x: number; y: number; z: number; w: number } {
  if (!q || typeof q !== 'object') return false;
  const o = q as Record<string, unknown>;
  return isFiniteNumber(o.x) && isFiniteNumber(o.y) && isFiniteNumber(o.z) && isFiniteNumber(o.w);
}

export class RealtimeHub {
  private readonly wss: WebSocketServer;
  private readonly sessions = new Map<WebSocket, ClientSession>();
  private readonly rooms = new Map<string, RoomState>();
  public readonly netConditions: NetConditions;
  private readonly conditionerDeps: LinkConditionerDeps;
  private readonly options: RealtimeHubOptions;
  private readonly now: () => number;
  private readonly raceTimer: ReturnType<typeof setInterval>;
  public readonly authority: NetAuthority;
  private readonly simTimer: ReturnType<typeof setInterval> | null = null;
  /** Real time the authority clock has caught up to, in ms (`performance.now`). */
  private simClock = 0;
  private simTicks = 0;
  public readonly limits: HubLimits;
  private readonly perIp = new Map<string, number>();
  private readonly heartbeat: ReturnType<typeof setInterval>;
  /** Shutting down: no new sockets or rooms. */
  private draining = false;

  constructor(httpServer: HttpServer, options: RealtimeHubOptions = {}) {
    this.netConditions = options.netConditions ?? NO_CONDITIONS;
    this.conditionerDeps = options.conditionerDeps ?? {};
    this.options = options;
    this.now = options.now ?? Date.now;
    this.raceTimer = setInterval(() => this.tickRaces(), options.raceTickMs ?? 200);
    this.raceTimer.unref?.();
    this.authority = options.authority ?? 'client';
    if (this.authority === 'server' && !options.manualAuthorityClock) {
      this.simClock = performance.now();
      this.simTimer = setInterval(() => this.runAuthorityClock(), 1000 / SIM_HZ / 2);
      this.simTimer.unref?.();
    }
    this.limits = { ...DEFAULT_HUB_LIMITS, ...options.limits };
    this.wss = new WebSocketServer({
      server: httpServer,
      path: '/ws',
      maxPayload: 64 * 1024,
    });

    this.wss.on('connection', (socket: WebSocket, req: IncomingMessage) => {
      this.handleConnection(socket, this.clientIp(req));
    });
    this.heartbeat = setInterval(() => this.checkHeartbeats(), this.limits.heartbeatSec * 1000);
    this.heartbeat.unref?.();
  }

  /** Sockets open now, and rooms with anyone in them. */
  public get stats(): { connections: number; rooms: number; draining: boolean } {
    return { connections: this.sessions.size, rooms: this.rooms.size, draining: this.draining };
  }

  private clientIp(req: IncomingMessage): string {
    if (this.options.trustProxy) {
      // A host's own client header first: Fly.io's, or Cloudflare's (a tunnel or its proxy).
      for (const name of ['fly-client-ip', 'cf-connecting-ip']) {
        const direct = req.headers[name];
        if (typeof direct === 'string' && direct.trim()) return direct.trim();
      }
      const xff = req.headers['x-forwarded-for'];
      const first = (Array.isArray(xff) ? xff[0] : xff)?.split(',')[0]?.trim();
      if (first) return first;
    }
    return req.socket.remoteAddress ?? 'unknown';
  }

  /** Drops sockets that did not answer the last ping, and pings the rest. */
  private checkHeartbeats(): void {
    for (const [socket, session] of this.sessions) {
      if (!session.alive) {
        socket.terminate();
        continue;
      }
      session.alive = false;
      try {
        socket.ping();
      } catch {
        socket.terminate();
      }
    }
  }

  /**
   * Stops taking players and tells those connected the server is going
   * away (1001), so their clients reconnect to the next one. For a
   * graceful shutdown.
   */
  public drain(): void {
    this.draining = true;
    for (const socket of this.sessions.keys()) socket.close(1001, 'Server restarting');
  }

  public getRoomSummaries(): Array<{ roomId: string; levelId: string | null; peerCount: number; peers: string[] }> {
    const out: Array<{ roomId: string; levelId: string | null; peerCount: number; peers: string[] }> = [];
    for (const room of this.rooms.values()) {
      const peers: string[] = [];
      for (const sess of room.peers.values()) {
        if (sess.info) peers.push(sess.info.name);
      }
      out.push({ roomId: room.roomId, levelId: room.levelId, peerCount: room.peers.size, peers });
    }
    return out;
  }

  private handleConnection(socket: WebSocket, ip = 'unknown'): void {
    if (this.draining) {
      socket.close(1001, 'Server restarting');
      return;
    }
    if (this.sessions.size >= this.limits.maxConnections) {
      socket.close(1013, 'Server full');
      return;
    }
    const fromIp = this.perIp.get(ip) ?? 0;
    if (fromIp >= this.limits.maxConnectionsPerIp) {
      socket.close(1013, 'Too many connections from this address');
      return;
    }
    this.perIp.set(ip, fromIp + 1);
    const peerId = `peer_${crypto.randomBytes(4).toString('hex')}`;
    const session: ClientSession = {
      peerId,
      socket,
      roomId: null,
      info: null,
      lastSnapshot: null,
      relevantPeers: new Set(),
      inbound: new LinkConditioner(this.netConditions, this.conditionerDeps),
      outbound: new LinkConditioner(this.netConditions, this.conditionerDeps),
      closed: false,
      ip,
      tokens: this.limits.messageBurst,
      tokensAt: performance.now(),
      overBudget: 0,
      alive: true,
      simEncoder: new SimStateEncoder(),
    };
    this.sessions.set(socket, session);
    socket.on('pong', () => {
      session.alive = true;
    });

    socket.on('message', (raw: Buffer | string) => {
      session.alive = true;
      if (!this.takeToken(session)) {
        if (++session.overBudget >= MAX_OVER_BUDGET) socket.close(1008, 'Too many messages');
        return;
      }
      session.overBudget = 0;
      let msg: WsClientMessage;
      try {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        msg = JSON.parse(text) as WsClientMessage;
      } catch {
        this.send(session, { type: 'error', message: 'Malformed WebSocket message' });
        return;
      }
      const type = msg && typeof msg === 'object' ? String(msg.type) : '';
      session.inbound.deliver(!isUnreliable(type), () => {
        // A delayed message can land after its sender left.
        if (session.closed) return;
        this.routeMessage(session, msg);
        this.flushRaces();
      });
    });

    const close = (): void => {
      if (session.closed) return;
      session.closed = true;
      const n = (this.perIp.get(session.ip) ?? 1) - 1;
      if (n > 0) this.perIp.set(session.ip, n);
      else this.perIp.delete(session.ip);
      this.leaveCurrentRoom(session);
      this.sessions.delete(socket);
      this.flushRaces();
    };
    socket.on('close', close);
    socket.on('error', close);
  }

  /** One message off the socket's budget; false when it has none left (the message is dropped). */
  private takeToken(session: ClientSession): boolean {
    const now = performance.now();
    const { messagesPerSecond, messageBurst } = this.limits;
    session.tokens = Math.min(messageBurst, session.tokens + ((now - session.tokensAt) / 1000) * messagesPerSecond);
    session.tokensAt = now;
    if (session.tokens < 1) return false;
    session.tokens -= 1;
    return true;
  }

  private routeMessage(session: ClientSession, msg: WsClientMessage): void {
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'ping': {
        if (isFiniteNumber(msg.sentAt)) {
          this.send(session, {
            type: 'pong',
            sentAt: msg.sentAt,
            serverTime: Date.now(),
          });
        }
        return;
      }

      case 'room:join': {
        const roomId = sanitizeRoomId(msg.roomId);
        const name = sanitizeCallsign(msg.name);
        const color: [number, number, number] = isValidColorTuple(msg.color)
          ? msg.color
          : [0.18, 0.62, 0.94];

        const levelId = sanitizeLevelId(msg.levelId);
        let room = this.rooms.get(roomId);
        // A player alone in the room may take it to another level; anyone else joins the room's level.
        const othersInRoom = room ? room.peers.size - (room.peers.has(session.peerId) ? 1 : 0) : 0;
        if (room?.levelId && levelId && room.levelId !== levelId && othersInRoom > 0) {
          this.send(session, { type: 'room:refused', roomId, reason: 'other_level', levelId: room.levelId });
          return;
        }
        const already = room?.peers.has(session.peerId) ?? false;
        if (!already && room && room.peers.size >= this.limits.maxPeersPerRoom) {
          this.send(session, { type: 'room:refused', roomId, reason: 'full' });
          return;
        }
        if (!room && (this.rooms.size >= this.limits.maxRooms || this.draining)) {
          this.send(session, { type: 'room:refused', roomId, reason: 'server_busy' });
          return;
        }

        this.leaveCurrentRoom(session);

        room = this.rooms.get(roomId);
        if (!room) {
          room = this.createRoom(roomId);
          this.rooms.set(roomId, room);
        }
        if (levelId && (!room.levelId || room.peers.size === 0)) room.levelId = levelId;

        const peerInfo: RoomPeerInfo = {
          peerId: session.peerId,
          name,
          color,
          joinedAt: Date.now(),
        };
        session.roomId = roomId;
        session.simEncoder = new SimStateEncoder();
        session.info = peerInfo;
        session.lastSnapshot = null;
        session.relevantPeers.clear();

        // Collect existing peers + up to relevancyLimit nearest initial snapshots
        const existingPeers: RoomPeerInfo[] = [];
        const existingSnapshots: PeerVehicleSnapshot[] = [];
        for (const other of room.peers.values()) {
          if (other.info) existingPeers.push(other.info);
          if (other.lastSnapshot && existingSnapshots.length < this.limits.relevancyLimit) {
            existingSnapshots.push(other.lastSnapshot);
            session.relevantPeers.add(other.peerId);
          }
        }

        room.peers.set(session.peerId, session);
        room.race.join(session.peerId, name, color);
        room.duels.join(session.peerId, name);

        this.send(session, {
          type: 'room:welcome',
          peerId: session.peerId,
          roomId,
          peers: existingPeers,
          snapshots: existingSnapshots,
          serverTime: Date.now(),
          ...(isConditioned(this.netConditions) ? { netConditions: this.netConditions } : {}),
          ...(this.authority === 'server' ? { authority: 'server' as const } : {}),
          ...(room.levelId ? { levelId: room.levelId } : {}),
        });

        this.broadcastRoom(
          room,
          {
            type: 'room:peer_joined',
            roomId,
            peer: peerInfo,
          },
          session.peerId,
        );
        return;
      }

      case 'room:leave': {
        this.leaveCurrentRoom(session);
        return;
      }

      case 'input:frames': {
        if (!session.roomId || !session.info) return;
        const room = this.rooms.get(session.roomId);
        const batch = parseInputBatch(msg.batch);
        if (room?.sim && batch && onRoomLevel(room, batch.cfg.levelId)) room.sim.receive(session.peerId, batch);
        if (isFiniteNumber(msg.simAck)) session.simEncoder.ack(msg.simAck);
        return;
      }

      case 'ws:state': {
        if (!session.roomId || !session.info) return;
        // The server runs the cars: a client's own idea of where its car is counts for nothing.
        if (this.authority === 'server') return;
        const room = this.rooms.get(session.roomId);
        if (!room) return;
        const s = msg.snapshot;
        if (!s || !isValidVec3(s.position) || !isValidQuat(s.rotation) || !isValidVec3(s.velocity)) {
          return;
        }
        const verifiedSnapshot: PeerVehicleSnapshot = {
          peerId: session.peerId,
          name: session.info.name,
          color: session.info.color,
          position: s.position,
          rotation: s.rotation,
          velocity: s.velocity,
          ...(isValidVec3(s.angularVelocity) ? { angularVelocity: s.angularVelocity } : {}),
          ...(isFiniteNumber(s.steerRad) ? { steerRad: Math.max(-1.2, Math.min(1.2, s.steerRad)) } : {}),
          ...(isFiniteNumber(s.wheelSpinRad) ? { wheelSpinRad: s.wheelSpinRad } : {}),
          ...(isFiniteNumber(s.throttle) ? { throttle: Math.max(0, Math.min(1, s.throttle)) } : {}),
          ...(isFiniteNumber(s.brake) ? { brake: Math.max(0, Math.min(1, s.brake)) } : {}),
          ...(typeof s.headlights === 'boolean' ? { headlights: s.headlights } : {}),
          ...(typeof s.ghosted === 'boolean' ? { ghosted: s.ghosted } : {}),
          ...(s.ghostReason === 'menu' || s.ghostReason === 'speedzone' || s.ghostReason === 'phase'
            ? { ghostReason: s.ghostReason }
            : {}),
          speedKmh: isFiniteNumber(s.speedKmh) ? Math.max(0, Math.min(400, s.speedKmh)) : 0,
          isDrifting: Boolean(s.isDrifting),
          ...(typeof s.vehicleId === 'string' && /^[a-z0-9][a-z0-9_.-]{0,63}$/.test(s.vehicleId) ? { vehicleId: s.vehicleId } : {}),
          propsSmashed: isFiniteNumber(s.propsSmashed) ? Math.max(0, Math.floor(s.propsSmashed)) : 0,
          seq: isFiniteNumber(s.seq) ? Math.floor(s.seq) : 0,
          timestamp: Date.now(),
          transport: 'websocket',
        };
        session.lastSnapshot = verifiedSnapshot;
        room.race.carState(session.peerId, s.position.x, s.position.z, this.now());
        duelCarState(room, session.peerId, s.position, s.rotation, s.ghosted === true, this.now());
        this.broadcastRelevantState(room, session, verifiedSnapshot);
        return;
      }

      case 'race:select': {
        const room = session.roomId ? this.rooms.get(session.roomId) : undefined;
        if (msg.ifNone === true && room?.race.track) return;
        if (room && typeof msg.levelId === 'string' && typeof msg.missionId === 'string' && onRoomLevel(room, msg.levelId)) {
          room.race.select(msg.levelId, msg.missionId, msg.mode === 'pursuit' ? 'pursuit' : 'race');
        }
        return;
      }

      case 'race:ready': {
        const room = session.roomId ? this.rooms.get(session.roomId) : undefined;
        if (room && typeof msg.levelId === 'string') {
          room.race.setReady(session.peerId, msg.ready === true, msg.levelId, this.now(), typeof msg.vehicleId === 'string' ? msg.vehicleId : undefined);
        }
        return;
      }

      case 'duel:ask': {
        const room = session.roomId ? this.rooms.get(session.roomId) : undefined;
        if (room && typeof msg.targetPeerId === 'string') room.duels.ask(session.peerId, msg.targetPeerId, this.now());
        return;
      }

      case 'duel:answer': {
        const room = session.roomId ? this.rooms.get(session.roomId) : undefined;
        room?.duels.answer(session.peerId, msg.yes === true, this.now(), msg.busy === true);
        return;
      }

      case 'duel:leave': {
        const room = session.roomId ? this.rooms.get(session.roomId) : undefined;
        room?.duels.giveUp(session.peerId, this.now());
        return;
      }

      case 'rtc:offer': {
        this.forwardSignaling(session, msg.targetPeerId, {
          type: 'rtc:offer',
          roomId: session.roomId ?? '',
          fromPeerId: session.peerId,
          sdp: msg.sdp,
        });
        return;
      }

      case 'rtc:answer': {
        this.forwardSignaling(session, msg.targetPeerId, {
          type: 'rtc:answer',
          roomId: session.roomId ?? '',
          fromPeerId: session.peerId,
          sdp: msg.sdp,
        });
        return;
      }

      case 'rtc:ice': {
        this.forwardSignaling(session, msg.targetPeerId, {
          type: 'rtc:ice',
          roomId: session.roomId ?? '',
          fromPeerId: session.peerId,
          candidate: msg.candidate,
        });
        return;
      }
    }
  }

  private forwardSignaling(
    sender: ClientSession,
    targetPeerId: string,
    payload: WsServerMessage,
  ): void {
    if (!sender.roomId || typeof targetPeerId !== 'string') return;
    const room = this.rooms.get(sender.roomId);
    if (!room) return;
    const target = room.peers.get(targetPeerId);
    if (!target) return;
    this.send(target, payload);
  }

  private leaveCurrentRoom(session: ClientSession): void {
    if (!session.roomId) return;
    const roomId = session.roomId;
    const room = this.rooms.get(roomId);
    session.roomId = null;
    session.info = null;
    session.lastSnapshot = null;
    session.relevantPeers.clear();

    if (!room) return;
    room.peers.delete(session.peerId);
    for (const peer of room.peers.values()) peer.relevantPeers.delete(session.peerId);
    room.race.leave(session.peerId, this.now());
    room.duels.leave(session.peerId, this.now());
    room.sim?.remove(session.peerId);
    if (room.peers.size === 0) {
      this.rooms.delete(roomId);
    } else {
      this.broadcastRoom(room, {
        type: 'room:peer_left',
        roomId,
        peerId: session.peerId,
      });
    }
  }

  /** Broadcasts `ws:state` only to recipients whose spatial relevancy bubble covers `sender`. */
  private broadcastRelevantState(room: RoomState, sender: ClientSession, snapshot: PeerVehicleSnapshot): void {
    const raceActive = room.race.snapshot(this.now()).phase !== 'lobby';
    const encoded = JSON.stringify({
      type: 'ws:state',
      roomId: room.roomId,
      snapshot,
    } satisfies WsServerMessage);

    for (const recipient of room.peers.values()) {
      if (recipient.peerId === sender.peerId) continue;
      if (raceActive || !recipient.lastSnapshot) {
        recipient.relevantPeers.add(sender.peerId);
        this.sendEncoded(recipient, 'ws:state', encoded);
        continue;
      }

      const opponent = room.duels.opponentOf(recipient.peerId);
      const candidates: RelevancyCandidate[] = [];
      for (const other of room.peers.values()) {
        if (other.peerId === recipient.peerId) continue;
        const snap = other.lastSnapshot;
        candidates.push(
          snap
            ? {
                peerId: other.peerId,
                x: snap.position.x,
                z: snap.position.z,
                vx: snap.velocity.x,
                vz: snap.velocity.z,
                pinned: other.peerId === opponent,
              }
            : { peerId: other.peerId, x: 0, z: 0, vx: 0, vz: 0, pinned: true },
        );
      }

      const rp = recipient.lastSnapshot;
      recipient.relevantPeers = selectRelevantPeersFor(
        { x: rp.position.x, z: rp.position.z, vx: rp.velocity.x, vz: rp.velocity.z },
        candidates,
        recipient.relevantPeers,
        {
          radiusM: this.limits.relevancyRadiusM,
          hysteresisM: this.limits.relevancyHysteresisM,
          limit: this.limits.relevancyLimit,
        },
      );

      if (recipient.relevantPeers.has(sender.peerId)) {
        this.sendEncoded(recipient, 'ws:state', encoded);
      }
    }
  }

  private broadcastRoom(room: RoomState, msg: WsServerMessage, excludePeerId?: string): void {
    const encoded = JSON.stringify(msg);
    for (const peer of room.peers.values()) {
      if (excludePeerId && peer.peerId === excludePeerId) continue;
      this.sendEncoded(peer, msg.type, encoded);
    }
  }

  private send(session: ClientSession, msg: WsServerMessage): void {
    this.sendEncoded(session, msg.type, JSON.stringify(msg));
  }

  private sendEncoded(session: ClientSession, type: string, encoded: string): void {
    const { socket } = session;
    session.outbound.deliver(!isUnreliable(type), () => {
      if (socket.readyState === WebSocket.OPEN) socket.send(encoded);
    });
  }

  private createRoom(roomId: string): RoomState {
    const room: RoomState = {
      roomId,
      levelId: null,
      peers: new Map(),
      raceDirty: false,
      sim: this.authority === 'server' ? new AuthorityRoom(this.options.authorityLevels ?? contentAuthorityLevel) : null,
      race: new RaceRoom(roomId, this.options.raceTracks ?? contentRaceTrack, {
        onChange: () => {
          room.raceDirty = true;
        },
        onFinished: (record) => this.options.onRaceFinished?.(record),
      }),
      duels: new DuelRoom(RACER_TUNING.duel, (asker, other) =>
        room.levelId ? (this.options.duelFinish ?? contentDuelFinish)(room.levelId, asker, other) : null,
      ),
    };
    return room;
  }

  private tickRaces(): void {
    const now = this.now();
    for (const room of this.rooms.values()) {
      room.race.tick(now);
      room.duels.tick(now, room.race.phase !== 'lobby');
    }
    this.flushRaces();
  }

  /** Sends each changed race to its room, and each changed duel to its two players, once however many things changed. */
  public flushRaces(): void {
    const now = this.now();
    for (const room of this.rooms.values()) {
      for (const peerId of room.duels.takeChanged()) {
        const peer = room.peers.get(peerId);
        if (peer) this.send(peer, { type: 'duel:state', roomId: room.roomId, duel: room.duels.stateFor(peerId, now) });
      }
      if (!room.raceDirty) continue;
      room.raceDirty = false;
      this.broadcastRoom(room, { type: 'race:state', roomId: room.roomId, race: room.race.snapshot(now) });
    }
  }

  /** Catches the authority clock up with real time, a fixed step at a time. */
  private runAuthorityClock(): void {
    const now = performance.now();
    let steps = Math.floor((now - this.simClock) * SIM_HZ / 1000);
    if (steps <= 0) return;
    if (steps > MAX_STEPS_PER_TICK) {
      // Stalled (a debugger, a sleeping laptop): drop the time rather than race through it.
      this.simClock = now - (1000 / SIM_HZ) * MAX_STEPS_PER_TICK;
      steps = MAX_STEPS_PER_TICK;
    }
    this.simClock += (steps * 1000) / SIM_HZ;
    for (let i = 0; i < steps; i++) this.stepAuthority();
  }

  /**
   * One fixed step of every room's cars; every third step, their states go
   * to the room and their positions to the race referee.
   */
  public stepAuthority(): void {
    this.simTicks++;
    const send = this.simTicks % Math.round(SIM_HZ / SIM_STATE_HZ) === 0;
    const now = this.now();
    for (const room of this.rooms.values()) {
      if (!room.sim) continue;
      room.sim.tick();
      if (!send || room.sim.carCount === 0) continue;
      const cars = room.sim.states();
      if (cars.length === 0) continue;
      const raceActive = room.race.snapshot(now).phase !== 'lobby';
      const byPeer = new Map(cars.map((c) => [c.peerId, c]));
      for (const peer of room.peers.values()) {
        const own = byPeer.get(peer.peerId);
        if (raceActive || !own) {
          this.send(peer, { type: 'sim:state', roomId: room.roomId, state: peer.simEncoder.encode(cars, room.sim.worldTime) });
          continue;
        }
        const opponent = room.duels.opponentOf(peer.peerId);
        const candidates: RelevancyCandidate[] = [];
        for (const c of cars) {
          if (c.peerId === peer.peerId) continue;
          candidates.push({
            peerId: c.peerId,
            x: c.s.position[0],
            z: c.s.position[2],
            vx: c.s.velocity[0],
            vz: c.s.velocity[2],
            pinned: c.peerId === opponent,
          });
        }
        peer.relevantPeers = selectRelevantPeersFor(
          { x: own.s.position[0], z: own.s.position[2], vx: own.s.velocity[0], vz: own.s.velocity[2] },
          candidates,
          peer.relevantPeers,
          {
            radiusM: this.limits.relevancyRadiusM,
            hysteresisM: this.limits.relevancyHysteresisM,
            limit: this.limits.relevancyLimit,
          },
        );
        const visible = cars.filter((c) => c.peerId === peer.peerId || peer.relevantPeers.has(c.peerId));
        this.send(peer, { type: 'sim:state', roomId: room.roomId, state: peer.simEncoder.encode(visible, room.sim.worldTime) });
      }
      for (const car of cars) {
        const [x, y, z] = car.s.position;
        const [qx, qy, qz, qw] = car.s.rotation;
        room.race.carState(car.peerId, x, z, now);
        duelCarState(room, car.peerId, { x, y, z }, { x: qx, y: qy, z: qz, w: qw }, Boolean(car.ghost), now);
      }
    }
    if (send) this.flushRaces();
  }

  public dispose(): void {
    clearInterval(this.raceTimer);
    clearInterval(this.heartbeat);
    if (this.simTimer) clearInterval(this.simTimer);
    this.wss.close();
  }
}
