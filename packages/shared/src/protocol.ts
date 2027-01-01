import type { DuelStateDTO } from './duel';
import type { InputBatchDTO, NetAuthority } from './netsim';
import type { SimStateWire } from './simCodec';
import type { RaceMode, RaceStateDTO } from './race';

export type TransportKind = 'webrtc' | 'websocket';

export interface Vec3DTO {
  x: number;
  y: number;
  z: number;
}

export interface QuatDTO {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface PeerVehicleSnapshot {
  peerId: string;
  name: string;
  color: [number, number, number];
  position: Vec3DTO;
  rotation: QuatDTO;
  velocity: Vec3DTO;
  angularVelocity?: Vec3DTO;
  steerRad?: number;
  wheelSpinRad?: number;
  throttle?: number;
  brake?: number;
  headlights?: boolean;
  ghosted?: boolean;
  ghostReason?: 'menu' | 'speedzone' | 'phase';
  speedKmh: number;
  isDrifting: boolean;
  /** The car the peer drives (a vehicle id), so others hear its engine; absent from older clients. */
  vehicleId?: string;
  propsSmashed: number;
  seq: number;
  timestamp: number;
  transport: TransportKind;
}

export interface RoomPeerInfo {
  peerId: string;
  name: string;
  color: [number, number, number];
  joinedAt: number;
}

/**
 * Network conditions the server adds to every link, for testing on one
 * machine (`bun run dev:mp`). `latencyMs` is added round trip, half each way;
 * `jitterMs` spreads each one-way delay by up to half of it either side;
 * `loss` (0..1) drops that share of unreliable messages (car states) on each
 * leg, client to server and server to client, as UDP would. All zero in
 * production.
 */
export interface NetConditions {
  latencyMs: number;
  jitterMs: number;
  loss: number;
}

export interface RunRecordDTO {
  id: string;
  playerName: string;
  roomId: string;
  topSpeedKmh: number;
  propsSmashed: number;
  durationSec: number;
  createdAt: number;
}

export interface PlayerProfileDTO {
  id: string;
  callsign: string;
  preferredColor: [number, number, number];
  totalPropsSmashed: number;
  bestSpeedKmh: number;
  updatedAt: number;
}

export type WsClientMessage =
  | {
      type: 'room:join';
      roomId: string;
      name: string;
      color: [number, number, number];
      /**
       * The level the client drives. The first player to bring one sets the
       * room's level; a join on another level is refused with 'other_level'.
       */
      levelId?: string;
    }
  | {
      type: 'room:leave';
      roomId: string;
    }
  | {
      type: 'ws:state';
      roomId: string;
      snapshot: Omit<PeerVehicleSnapshot, 'peerId' | 'transport'>;
    }
  | {
      type: 'rtc:offer';
      roomId: string;
      targetPeerId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'rtc:answer';
      roomId: string;
      targetPeerId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'rtc:ice';
      roomId: string;
      targetPeerId: string;
      candidate: RTCIceCandidateInit;
    }
  | {
      type: 'ping';
      sentAt: number;
    }
  | {
      /** Pick the race for the next start (lobby only). */
      type: 'race:select';
      levelId: string;
      missionId: string;
      /** 'race' when absent. In cops and robbers any mission will do: only its start is used. */
      mode?: RaceMode;
      /** Only if nobody has picked one yet: sent along with a Ready, it must not undo what others did meanwhile. */
      ifNone?: boolean;
    }
  | {
      /** Ready or not for the selected race. A client on another level cannot be ready. */
      type: 'race:ready';
      ready: boolean;
      levelId: string;
      /** The car the client races in; a class race refuses a car of another class. */
      vehicleId?: string;
    }
  | {
      /** Ask a player nearby for a race to a finish the server picks; asking one who has just asked is a yes. */
      type: 'duel:ask';
      targetPeerId: string;
    }
  | {
      /** The answer to that; `busy` when it is the game that says no, as its player is in an event. */
      type: 'duel:answer';
      yes: boolean;
      busy?: boolean;
    }
  | {
      /** Takes a question back, or gives up the race. */
      type: 'duel:leave';
    }
  | {
      /** The player's newest inputs, when the server runs the cars (see `netsim.ts`). */
      type: 'input:frames';
      roomId: string;
      batch: InputBatchDTO;
      /** The newest `sim:state` received, so the server can send the next as changes from it. */
      simAck?: number;
    };

export type WsServerMessage =
  | {
      type: 'room:welcome';
      peerId: string;
      roomId: string;
      peers: RoomPeerInfo[];
      snapshots: PeerVehicleSnapshot[];
      serverTime: number;
      /** Present when the server simulates a poor network. */
      netConditions?: NetConditions;
      /** 'server' when the server runs every car: send `input:frames`, not `ws:state`. Absent means 'client'. */
      authority?: NetAuthority;
      /** The room's level; absent until a player who names one has joined. */
      levelId?: string;
    }
  | {
      /** Every car the server runs in the room, after its latest step (decode with `SimStateDecoder`). */
      type: 'sim:state';
      roomId: string;
      state: SimStateWire;
    }
  | {
      type: 'race:state';
      roomId: string;
      race: RaceStateDTO;
    }
  | {
      /** The race with another player the receiver is in, or asked for; null when there is none (any more). */
      type: 'duel:state';
      roomId: string;
      duel: DuelStateDTO | null;
    }
  | {
      type: 'room:peer_joined';
      roomId: string;
      peer: RoomPeerInfo;
    }
  | {
      type: 'room:peer_left';
      roomId: string;
      peerId: string;
    }
  | {
      type: 'ws:state';
      roomId: string;
      snapshot: PeerVehicleSnapshot;
    }
  | {
      type: 'rtc:offer';
      roomId: string;
      fromPeerId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'rtc:answer';
      roomId: string;
      fromPeerId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'rtc:ice';
      roomId: string;
      fromPeerId: string;
      candidate: RTCIceCandidateInit;
    }
  | {
      type: 'pong';
      sentAt: number;
      serverTime: number;
    }
  | {
      type: 'error';
      message: string;
    }
  | {
      /**
       * A join turned away: the room has a full grid, the server has all the
       * rooms it takes, or the room plays another level ('other_level', with
       * that level in `levelId` so the client can load it and join again).
       */
      type: 'room:refused';
      roomId: string;
      reason: 'full' | 'server_busy' | 'other_level';
      levelId?: string;
    };

export interface WebRTCDataPacket {
  type: 'rtc:telemetry' | 'rtc:ping' | 'rtc:pong';
  snapshot?: Omit<PeerVehicleSnapshot, 'transport'>;
  sentAt?: number;
}

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function sanitizeRoomId(raw: unknown): string {
  if (typeof raw !== 'string') return 'proving-ground';
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '').slice(0, 32);
  return cleaned || 'proving-ground';
}

export function sanitizeCallsign(raw: unknown): string {
  if (typeof raw !== 'string') return 'Driver-99';
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 20);
  return cleaned || 'Driver-99';
}

export function isValidColorTuple(raw: unknown): raw is [number, number, number] {
  return (
    Array.isArray(raw) &&
    raw.length === 3 &&
    isFiniteNumber(raw[0]) &&
    isFiniteNumber(raw[1]) &&
    isFiniteNumber(raw[2]) &&
    raw[0] >= 0 &&
    raw[0] <= 1 &&
    raw[1] >= 0 &&
    raw[1] <= 1 &&
    raw[2] >= 0 &&
    raw[2] <= 1
  );
}
