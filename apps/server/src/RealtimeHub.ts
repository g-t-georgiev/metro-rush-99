import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import {
  isFiniteNumber,
  isValidColorTuple,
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

/** Car states are sent many times a second and the next one replaces a lost one: they may be dropped. */
function isUnreliable(type: string): boolean {
  return type === 'ws:state' || type === 'input:frames' || type === 'sim:state';
}

/** Fixed steps one tick of the server's timer may run at most, after a stall (a quarter second). */
const MAX_STEPS_PER_TICK = 15;

interface ClientSession {
  peerId: string;
  socket: WebSocket;
  roomId: string | null;
  info: RoomPeerInfo | null;
  lastSnapshot: PeerVehicleSnapshot | null;
  /** Client to server, and server to client. */
  inbound: LinkConditioner;
  outbound: LinkConditioner;
  closed: boolean;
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
}

interface RoomState {
  roomId: string;
  peers: Map<string, ClientSession>;
  race: RaceRoom;
  /** The race changed since it was last sent to the room. */
  raceDirty: boolean;
  /** The room's cars, when the server runs them. */
  sim: AuthorityRoom | null;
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
    this.wss = new WebSocketServer({
      server: httpServer,
      path: '/ws',
      maxPayload: 64 * 1024,
    });

    this.wss.on('connection', (socket: WebSocket, _req: IncomingMessage) => {
      this.handleConnection(socket);
    });
  }

  public getRoomSummaries(): Array<{ roomId: string; peerCount: number; peers: string[] }> {
    const out: Array<{ roomId: string; peerCount: number; peers: string[] }> = [];
    for (const room of this.rooms.values()) {
      const peers: string[] = [];
      for (const sess of room.peers.values()) {
        if (sess.info) peers.push(sess.info.name);
      }
      out.push({ roomId: room.roomId, peerCount: room.peers.size, peers });
    }
    return out;
  }

  private handleConnection(socket: WebSocket): void {
    const peerId = `peer_${crypto.randomBytes(4).toString('hex')}`;
    const session: ClientSession = {
      peerId,
      socket,
      roomId: null,
      info: null,
      lastSnapshot: null,
      inbound: new LinkConditioner(this.netConditions, this.conditionerDeps),
      outbound: new LinkConditioner(this.netConditions, this.conditionerDeps),
      closed: false,
      simEncoder: new SimStateEncoder(),
    };
    this.sessions.set(socket, session);

    socket.on('message', (raw: Buffer | string) => {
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
      session.closed = true;
      this.leaveCurrentRoom(session);
      this.sessions.delete(socket);
      this.flushRaces();
    };
    socket.on('close', close);
    socket.on('error', close);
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

        this.leaveCurrentRoom(session);

        let room = this.rooms.get(roomId);
        if (!room) {
          room = this.createRoom(roomId);
          this.rooms.set(roomId, room);
        }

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

        // Collect existing peers + latest snapshots before inserting self
        const existingPeers: RoomPeerInfo[] = [];
        const existingSnapshots: PeerVehicleSnapshot[] = [];
        for (const other of room.peers.values()) {
          if (other.info) existingPeers.push(other.info);
          if (other.lastSnapshot) existingSnapshots.push(other.lastSnapshot);
        }

        room.peers.set(session.peerId, session);
        room.race.join(session.peerId, name, color);

        this.send(session, {
          type: 'room:welcome',
          peerId: session.peerId,
          roomId,
          peers: existingPeers,
          snapshots: existingSnapshots,
          serverTime: Date.now(),
          ...(isConditioned(this.netConditions) ? { netConditions: this.netConditions } : {}),
          ...(this.authority === 'server' ? { authority: 'server' as const } : {}),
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
        if (room?.sim && batch) room.sim.receive(session.peerId, batch);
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
          speedKmh: isFiniteNumber(s.speedKmh) ? Math.max(0, Math.min(400, s.speedKmh)) : 0,
          isDrifting: Boolean(s.isDrifting),
          propsSmashed: isFiniteNumber(s.propsSmashed) ? Math.max(0, Math.floor(s.propsSmashed)) : 0,
          seq: isFiniteNumber(s.seq) ? Math.floor(s.seq) : 0,
          timestamp: Date.now(),
          transport: 'websocket',
        };
        session.lastSnapshot = verifiedSnapshot;
        room.race.carState(session.peerId, s.position.x, s.position.z, this.now());
        this.broadcastRoom(
          room,
          {
            type: 'ws:state',
            roomId: session.roomId,
            snapshot: verifiedSnapshot,
          },
          session.peerId,
        );
        return;
      }

      case 'race:select': {
        const room = session.roomId ? this.rooms.get(session.roomId) : undefined;
        if (room && typeof msg.levelId === 'string' && typeof msg.missionId === 'string') {
          room.race.select(msg.levelId, msg.missionId, msg.mode === 'pursuit' ? 'pursuit' : 'race');
        }
        return;
      }

      case 'race:ready': {
        const room = session.roomId ? this.rooms.get(session.roomId) : undefined;
        if (room && typeof msg.levelId === 'string') {
          room.race.setReady(session.peerId, msg.ready === true, msg.levelId, this.now());
        }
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

    if (!room) return;
    room.peers.delete(session.peerId);
    room.race.leave(session.peerId, this.now());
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
      peers: new Map(),
      raceDirty: false,
      sim: this.authority === 'server' ? new AuthorityRoom(this.options.authorityLevels ?? contentAuthorityLevel) : null,
      race: new RaceRoom(roomId, this.options.raceTracks ?? contentRaceTrack, {
        onChange: () => {
          room.raceDirty = true;
        },
        onFinished: (record) => this.options.onRaceFinished?.(record),
      }),
    };
    return room;
  }

  private tickRaces(): void {
    const now = this.now();
    for (const room of this.rooms.values()) room.race.tick(now);
    this.flushRaces();
  }

  /** Sends each changed race to its room, once however many things changed. */
  public flushRaces(): void {
    const now = this.now();
    for (const room of this.rooms.values()) {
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
      for (const peer of room.peers.values()) {
        this.send(peer, { type: 'sim:state', roomId: room.roomId, state: peer.simEncoder.encode(cars, room.sim.worldTime) });
      }
      for (const car of cars) room.race.carState(car.peerId, car.s.position[0], car.s.position[2], now);
    }
    if (send) this.flushRaces();
  }

  public dispose(): void {
    clearInterval(this.raceTimer);
    if (this.simTimer) clearInterval(this.simTimer);
    this.wss.close();
  }
}
