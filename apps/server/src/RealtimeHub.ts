import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import {
  isFiniteNumber,
  isValidColorTuple,
  NetConditions,
  PeerVehicleSnapshot,
  RoomPeerInfo,
  sanitizeCallsign,
  sanitizeRoomId,
  WsClientMessage,
  WsServerMessage,
} from '@metro/shared';
import { WebSocket, WebSocketServer } from 'ws';
import { isConditioned, LinkConditioner, LinkConditionerDeps, NO_CONDITIONS } from './linkConditioner';

/** Car states are sent many times a second and the next one replaces a lost one: they may be dropped. */
function isUnreliable(type: string): boolean {
  return type === 'ws:state';
}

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
}

export interface RealtimeHubOptions {
  /** Simulated latency, jitter and loss on every link (`bun run dev:mp`). None by default. */
  netConditions?: NetConditions;
  /** For tests: a seeded random source and fake clock. */
  conditionerDeps?: LinkConditionerDeps;
}

interface RoomState {
  roomId: string;
  peers: Map<string, ClientSession>;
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

  constructor(httpServer: HttpServer, options: RealtimeHubOptions = {}) {
    this.netConditions = options.netConditions ?? NO_CONDITIONS;
    this.conditionerDeps = options.conditionerDeps ?? {};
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
        if (!session.closed) this.routeMessage(session, msg);
      });
    });

    const close = (): void => {
      session.closed = true;
      this.leaveCurrentRoom(session);
      this.sessions.delete(socket);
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
          room = { roomId, peers: new Map() };
          this.rooms.set(roomId, room);
        }

        const peerInfo: RoomPeerInfo = {
          peerId: session.peerId,
          name,
          color,
          joinedAt: Date.now(),
        };
        session.roomId = roomId;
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

        this.send(session, {
          type: 'room:welcome',
          peerId: session.peerId,
          roomId,
          peers: existingPeers,
          snapshots: existingSnapshots,
          serverTime: Date.now(),
          ...(isConditioned(this.netConditions) ? { netConditions: this.netConditions } : {}),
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

      case 'ws:state': {
        if (!session.roomId || !session.info) return;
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

  public dispose(): void {
    this.wss.close();
  }
}
