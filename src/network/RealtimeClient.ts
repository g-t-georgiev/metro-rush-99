import {
  InputBatchDTO,
  NetAuthority,
  NetConditions,
  PeerVehicleSnapshot,
  RaceMode,
  RaceStateDTO,
  DuelStateDTO,
  RoomPeerInfo,
  SimCarDTO,
  SimStateDecoder,
  TransportKind,
  WebRTCDataPacket,
  WsClientMessage,
  WsServerMessage,
} from '@metro/shared';
import { openRoomId } from './sessionParams';

/** `offline` means this build has no realtime backend, so no socket is opened. */
export type WsConnectionState = 'offline' | 'disconnected' | 'connecting' | 'connected';
export type RtcPeerState = 'new' | 'signaling' | 'connected' | 'closed' | 'failed';

export interface PeerLinkStatus {
  peerId: string;
  name: string;
  color: [number, number, number];
  rtcState: RtcPeerState;
  activeTransport: TransportKind;
  lastSnapshot: PeerVehicleSnapshot | null;
}

export interface NetworkStatusSnapshot {
  wsState: WsConnectionState;
  wsRttMs: number;
  roomId: string;
  localPeerId: string | null;
  callsign: string;
  peers: PeerLinkStatus[];
  /** The network the server simulates, when it does (`bun run dev:mp`). */
  netConditions: NetConditions | null;
  /** The room's race as the server last sent it; null until it has. */
  race: RaceStateDTO | null;
  /** `performance.now()` when `race` arrived, to count its timers down locally. */
  raceReceivedAt: number;
  /** Who runs the cars' physics in this room. */
  authority: NetAuthority;
  /** How the prediction of the player's car is doing, when the server runs the cars. */
  prediction: { corrections: number; lastError: number; pending: number } | null;
  /** Why the server turned this client away (a full room or server); null once in a room. */
  refused: string | null;
  /** The player allows direct WebRTC links (off by default; they share IP addresses). */
  directLinks: boolean;
}

export interface RealtimeClientOptions {
  /** false when the build has no `/ws` backend (static previews). */
  enabled?: boolean;
  /**
   * Direct WebRTC links between peers, off by default. They only make other
   * cars look smoother: the server still gets every car state and decides
   * races. Both players must have them on; a link shows each one's IP address
   * to the other (or the TURN relay's, when the server configures one).
   */
  directLinks?: boolean;
  /** The level this client drives: rooms play one level and refuse joins from another. */
  levelId?: string;
}

interface ManagedPeer {
  info: RoomPeerInfo;
  pc: RTCPeerConnection | null;
  dc: RTCDataChannel | null;
  rtcState: RtcPeerState;
  lastSnapshot: PeerVehicleSnapshot | null;
  /** `performance.now()` of the last car state that came over the direct link. */
  rtcReceivedAt: number;
  /** Link attempts this client started (it starts them when its id is the larger). */
  rtcAttempts: number;
  /** `performance.now()` when this client may start the next attempt. */
  rtcNextAttemptAt: number;
}

/** Fallback when the server has no `/api/ice-servers` (or it fails): public STUN only. */
const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
/** A direct link's car states count as live this long; older, the server's states are drawn again. */
const RTC_FRESH_MS = 300;
/** How often a link that is down or stuck is looked at again. */
const RTC_RETRY_CHECK_MS = 5000;

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const vec3 = (v: unknown): v is { x: number; y: number; z: number } => {
  const o = v as { x?: unknown; y?: unknown; z?: unknown } | null;
  return !!o && finite(o.x) && finite(o.y) && finite(o.z) && Math.abs(o.x) < 1e6 && Math.abs(o.y) < 1e6 && Math.abs(o.z) < 1e6;
};
const quat = (v: unknown): v is { x: number; y: number; z: number; w: number } => {
  const o = v as { x?: unknown; y?: unknown; z?: unknown; w?: unknown } | null;
  return !!o && finite(o.x) && finite(o.y) && finite(o.z) && finite(o.w);
};

export class RealtimeClient {
  private ws: WebSocket | null = null;
  private wsState: WsConnectionState;
  private wsRttMs = 0;
  private reconnectTimer: number | null = null;
  private refused: string | null = null;
  /** Closes in a row without getting into a room: the reconnect waits longer each time, up to half a minute. */
  private failedConnects = 0;
  private pingTimer: number | null = null;
  private disposed = false;

  private roomId = 'proving-ground';
  private callsign = 'Kestrel-01';
  private color: [number, number, number] = [0.92, 0.22, 0.14];
  private localPeerId: string | null = null;
  private joinedRoomId: string | null = null;
  private netConditions: NetConditions | null = null;
  private race: RaceStateDTO | null = null;
  private raceReceivedAt = 0;
  private duel: DuelStateDTO | null = null;
  private duelReceivedAt = 0;
  private authority: NetAuthority = 'client';
  private readonly simDecoder = new SimStateDecoder();
  private readonly enabled: boolean;
  private directLinks: boolean;
  private iceServersLoad: Promise<void> | null = null;
  private rtcRetryTimer: number | null = null;
  private readonly levelId: string | undefined;

  private readonly peers = new Map<string, ManagedPeer>();
  private readonly statusListeners = new Set<(status: NetworkStatusSnapshot) => void>();

  public onPeerSnapshot: ((snapshot: PeerVehicleSnapshot) => void) | null = null;
  public onPeerJoined: ((peer: RoomPeerInfo) => void) | null = null;
  public onPeerLeft: ((peerId: string) => void) | null = null;
  /** Shown in the status (`PredictedCar.stats`); set by whoever predicts the player's car. */
  public predictionStats: { corrections: number; lastError: number; pending: number } | null = null;
  /** The server's state of this client's own car, when the server runs the cars. */
  public onOwnCarState: ((car: SimCarDTO) => void) | null = null;
  /** The room switched to or from server-run cars (on joining). */
  public onAuthorityChanged: ((authority: NetAuthority) => void) | null = null;
  /**
   * The room plays another level. Load that level and join the room again
   * from a client on it; with no handler the refusal is only shown.
   */
  public onRoomOnOtherLevel: ((roomId: string, levelId: string) => void) | null = null;

  /** STUN, plus TURN when the server configures a relay (`GET /api/ice-servers`). */
  private rtcConfig: RTCConfiguration = { iceServers: DEFAULT_ICE_SERVERS };

  constructor(options: RealtimeClientOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.directLinks = options.directLinks ?? false;
    this.levelId = options.levelId;
    if (options.levelId) this.roomId = openRoomId(options.levelId);
    this.wsState = this.enabled ? 'disconnected' : 'offline';
    if (this.directLinks) this.startDirectLinks();
  }

  /** Whether direct WebRTC links are on. */
  public get directLinksEnabled(): boolean {
    return this.directLinks;
  }

  /**
   * Turns direct WebRTC links on or off for this session. Off closes every
   * link at once; car states keep coming through the server either way.
   */
  public setDirectLinks(on: boolean): void {
    if (on === this.directLinks) return;
    this.directLinks = on;
    if (on) {
      this.startDirectLinks();
      for (const peer of this.peers.values()) this.maybeInitiate(peer);
    } else {
      if (this.rtcRetryTimer !== null) window.clearInterval(this.rtcRetryTimer);
      this.rtcRetryTimer = null;
      for (const peer of this.peers.values()) this.closePeerLink(peer, 'new');
    }
    this.emitStatus();
  }

  private startDirectLinks(): void {
    void this.loadIceServers();
    if (this.rtcRetryTimer === null && typeof window !== 'undefined') {
      this.rtcRetryTimer = window.setInterval(() => this.retryLinks(), RTC_RETRY_CHECK_MS);
    }
  }

  /** Fetches the ICE servers once; on any failure the public STUN server stays. */
  private loadIceServers(): Promise<void> {
    if (!this.enabled || typeof fetch === 'undefined') return Promise.resolve();
    this.iceServersLoad ??= fetch('/api/ice-servers')
      .then((res) => (res.ok ? (res.json() as Promise<{ iceServers?: RTCIceServer[] }>) : null))
      .then((body) => {
        if (Array.isArray(body?.iceServers) && body.iceServers.length > 0) {
          this.rtcConfig = { iceServers: body.iceServers };
        }
      })
      .catch(() => {
        this.iceServersLoad = null; // try again on the next link
      });
    return this.iceServersLoad ?? Promise.resolve();
  }

  /** The larger peer id starts each link, so two clients never both offer. */
  private isInitiator(peer: ManagedPeer): boolean {
    return this.localPeerId !== null && this.localPeerId > peer.info.peerId;
  }

  private maybeInitiate(peer: ManagedPeer): void {
    // With the server running the cars there is nothing for peers to send each other.
    if (!this.directLinks || this.authority === 'server' || !this.isInitiator(peer) || peer.pc) return;
    peer.rtcAttempts++;
    // 10 s, 20 s, 40 s, then every minute: covers a friend who turns direct links on later.
    peer.rtcNextAttemptAt = performance.now() + Math.min(60_000, 10_000 * 2 ** (peer.rtcAttempts - 1));
    void this.initiatePeerConnection(peer);
  }

  /** Starts a link again where it failed, closed, or never got past signaling. */
  private retryLinks(): void {
    if (!this.directLinks) return;
    const now = performance.now();
    for (const peer of this.peers.values()) {
      if (!this.isInitiator(peer) || peer.dc?.readyState === 'open' || now < peer.rtcNextAttemptAt) continue;
      this.closePeerLink(peer, 'new');
      this.maybeInitiate(peer);
    }
  }

  private closePeerLink(peer: ManagedPeer, state: RtcPeerState): void {
    const { pc, dc } = peer;
    peer.pc = null;
    peer.dc = null;
    peer.rtcState = state;
    peer.rtcReceivedAt = 0;
    if (dc) {
      dc.onopen = dc.onclose = dc.onmessage = null;
      dc.close();
    }
    if (pc) {
      pc.onicecandidate = pc.onconnectionstatechange = pc.ondatachannel = null;
      pc.close();
    }
  }

  public subscribe(listener: (status: NetworkStatusSnapshot) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.getStatus());
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  /** Nobody else is in the room (or there is no room). */
  public get alone(): boolean {
    return this.peers.size === 0;
  }

  public getStatus(): NetworkStatusSnapshot {
    const peers: PeerLinkStatus[] = [];
    for (const p of this.peers.values()) {
      const rtcOpen = p.dc?.readyState === 'open';
      peers.push({
        peerId: p.info.peerId,
        name: p.info.name,
        color: p.info.color,
        rtcState: p.rtcState,
        activeTransport: rtcOpen ? 'webrtc' : 'websocket',
        lastSnapshot: p.lastSnapshot,
      });
    }
    return {
      wsState: this.wsState,
      wsRttMs: this.wsRttMs,
      roomId: this.roomId,
      localPeerId: this.localPeerId,
      callsign: this.callsign,
      peers,
      netConditions: this.netConditions,
      race: this.race,
      raceReceivedAt: this.raceReceivedAt,
      authority: this.authority,
      refused: this.refused,
      directLinks: this.directLinks,
      prediction: this.predictionStats
        ? {
            corrections: this.predictionStats.corrections,
            lastError: this.predictionStats.lastError,
            pending: this.predictionStats.pending,
          }
        : null,
    };
  }

  private emitStatus(): void {
    const snap = this.getStatus();
    for (const fn of this.statusListeners) {
      fn(snap);
    }
  }

  public connect(roomId = 'proving-ground', callsign = 'Kestrel-01', color?: [number, number, number]): void {
    // dispose() is terminal: a disposed client must never reopen its socket.
    if (this.disposed) return;
    this.roomId = roomId;
    this.callsign = callsign;
    if (color) this.color = color;

    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      if (this.ws.readyState === WebSocket.OPEN) {
        this.sendWs({
          type: 'room:join',
          roomId: this.roomId,
          name: this.callsign,
          color: this.color,
          ...this.levelField(),
        });
      }
      return;
    }

    this.openSocket();
  }

  /** The room the server last welcomed this client into; null before any. */
  public joinedRoom(): string | null {
    return this.joinedRoomId;
  }

  public joinRoom(roomId: string, callsign: string, color?: [number, number, number]): void {
    this.roomId = roomId;
    this.callsign = callsign;
    if (color) this.color = color;
    this.clearPeers();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendWs({
        type: 'room:join',
        roomId: this.roomId,
        name: this.callsign,
        color: this.color,
        ...this.levelField(),
      });
    } else {
      this.connect(roomId, callsign, color);
    }
  }

  private levelField(): { levelId?: string } {
    return this.levelId ? { levelId: this.levelId } : {};
  }

  private openSocket(): void {
    if (this.disposed) return;
    if (!this.enabled) {
      this.wsState = 'offline';
      this.emitStatus();
      return;
    }
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;

    this.wsState = 'connecting';
    this.emitStatus();

    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      this.wsState = 'connected';
      this.emitStatus();
      this.sendWs({
        type: 'room:join',
        roomId: this.roomId,
        name: this.callsign,
        color: this.color,
        ...this.levelField(),
      });

      if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        this.sendWs({ type: 'ping', sentAt: performance.now() });
      }, 3000);
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as WsServerMessage;
        this.handleServerMessage(msg);
      } catch {
        // Ignore malformed server frames
      }
    };

    ws.onclose = (event) => {
      this.wsState = 'disconnected';
      // 1013: the server is full (try again later); 1001: it is restarting.
      if (event.code === 1013) this.refused = event.reason || 'Server full';
      this.failedConnects++;
      this.localPeerId = null;
      this.race = null;
        this.duel = null;
      this.setAuthority('client');
      this.clearPeers();
      if (this.pingTimer !== null) {
        window.clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      this.emitStatus();

      if (!this.disposed) {
        if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
        const wait = Math.min(30_000, 2500 * 2 ** Math.max(0, this.failedConnects - 1));
        this.reconnectTimer = window.setTimeout(() => this.openSocket(), wait);
      }
    };

    ws.onerror = () => {
      ws.close();
    };
  }

  private handleServerMessage(msg: WsServerMessage): void {
    switch (msg.type) {
      case 'pong': {
        this.wsRttMs = Math.max(1, Math.round(performance.now() - msg.sentAt));
        this.emitStatus();
        return;
      }

      case 'room:refused': {
        // The server keeps the client where it was: a reconnect goes back there, not to the refused room.
        if (this.joinedRoomId) this.roomId = this.joinedRoomId;
        if (msg.reason === 'other_level' && msg.levelId) {
          this.refused = `Room ${msg.roomId} plays ${msg.levelId}`;
          this.emitStatus();
          this.onRoomOnOtherLevel?.(msg.roomId, msg.levelId);
          return;
        }
        this.refused = msg.reason === 'full' ? `Room ${msg.roomId} is full` : 'The server has no room for a new game right now';
        this.emitStatus();
        return;
      }

      case 'room:welcome': {
        this.refused = null;
        this.failedConnects = 0;
        this.localPeerId = msg.peerId;
        this.roomId = msg.roomId;
        this.joinedRoomId = msg.roomId;
        this.netConditions = msg.netConditions ?? null;
        this.setAuthority(msg.authority ?? 'client');
        this.simDecoder.reset();
        this.race = null;
        this.duel = null;
        this.clearPeers();

        for (const peer of msg.peers) {
          this.registerPeer(peer);
        }
        for (const snap of msg.snapshots) {
          const p = this.peers.get(snap.peerId);
          if (p) {
            p.lastSnapshot = snap;
            this.onPeerSnapshot?.(snap);
          }
        }
        this.emitStatus();
        return;
      }

      case 'room:peer_joined': {
        if (msg.peer.peerId === this.localPeerId) return;
        this.registerPeer(msg.peer);
        this.emitStatus();
        return;
      }

      case 'room:peer_left': {
        this.removePeer(msg.peerId);
        this.emitStatus();
        return;
      }

      case 'ws:state': {
        const peer = this.peers.get(msg.snapshot.peerId);
        if (peer) {
          // The server's copy is the one races and the room go by. A live direct
          // link only draws the car sooner; when it goes quiet the server's states show again.
          const rtcLive = peer.dc?.readyState === 'open' && performance.now() - peer.rtcReceivedAt < RTC_FRESH_MS;
          if (!rtcLive) {
            peer.lastSnapshot = msg.snapshot;
            this.onPeerSnapshot?.(msg.snapshot);
          }
        }
        return;
      }

      case 'sim:state': {
        const cars = this.simDecoder.decode(msg.state);
        if (!cars) return;
        const serverTimeMs = msg.state.time;
        for (const car of cars) {
          if (car.peerId === this.localPeerId) {
            this.onOwnCarState?.(car);
            continue;
          }
          const peer = this.peers.get(car.peerId);
          if (!peer) continue;
          const [x, y, z] = car.s.position;
          const [qx, qy, qz, qw] = car.s.rotation;
          const [vx, vy, vz] = car.s.velocity;
          const [avx, avy, avz] = car.s.angularVelocity;
          const ghostReason: PeerVehicleSnapshot['ghostReason'] =
            car.ghost === 1 ? 'menu' : car.ghost === 2 ? 'speedzone' : undefined;
          const snap: PeerVehicleSnapshot = {
            peerId: car.peerId,
            name: peer.info.name,
            color: peer.info.color,
            position: { x, y, z },
            rotation: { x: qx, y: qy, z: qz, w: qw },
            velocity: { x: vx, y: vy, z: vz },
            angularVelocity: { x: avx, y: avy, z: avz },
            steerRad: car.s.steer,
            speedKmh: car.kmh,
            isDrifting: car.drift,
            headlights: Boolean(car.hl),
            ghosted: ghostReason !== undefined,
            ...(ghostReason ? { ghostReason } : {}),
            ...(car.vehicleId ? { vehicleId: car.vehicleId } : {}),
            propsSmashed: 0,
            seq: car.ack,
            // Server world time: remote cars are drawn on the server's clock (see `SnapshotBuffer`).
            timestamp: serverTimeMs,
            transport: 'websocket',
          };
          peer.lastSnapshot = snap;
          this.onPeerSnapshot?.(snap);
        }
        return;
      }

      case 'race:state': {
        this.race = msg.race;
        this.raceReceivedAt = performance.now();
        this.emitStatus();
        return;
      }

      case 'duel:state': {
        this.duel = msg.duel;
        this.duelReceivedAt = performance.now();
        return;
      }

      case 'rtc:offer': {
        void this.handleRtcOffer(msg.fromPeerId, msg.sdp);
        return;
      }

      case 'rtc:answer': {
        void this.handleRtcAnswer(msg.fromPeerId, msg.sdp);
        return;
      }

      case 'rtc:ice': {
        void this.handleRtcIce(msg.fromPeerId, msg.candidate);
        return;
      }
    }
  }

  private registerPeer(info: RoomPeerInfo): void {
    if (this.peers.has(info.peerId)) return;

    const managed: ManagedPeer = {
      info,
      pc: null,
      dc: null,
      rtcState: 'new',
      lastSnapshot: null,
      rtcReceivedAt: 0,
      rtcAttempts: 0,
      rtcNextAttemptAt: 0,
    };
    this.peers.set(info.peerId, managed);
    this.onPeerJoined?.(info);
    this.maybeInitiate(managed);
  }

  private createPeerConnection(managed: ManagedPeer): RTCPeerConnection | null {
    if (!this.directLinks || this.authority === 'server' || typeof RTCPeerConnection === 'undefined') return null;

    const pc = new RTCPeerConnection(this.rtcConfig);
    managed.pc = pc;
    managed.rtcState = 'signaling';

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.sendWs({
          type: 'rtc:ice',
          roomId: this.roomId,
          targetPeerId: managed.info.peerId,
          candidate: ev.candidate.toJSON(),
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        managed.rtcState = 'connected';
      } else if (pc.connectionState === 'failed') {
        managed.rtcState = 'failed';
      } else if (pc.connectionState === 'closed') {
        managed.rtcState = 'closed';
      }
      this.emitStatus();
    };

    pc.ondatachannel = (ev) => {
      this.attachDataChannel(managed, ev.channel);
    };

    return pc;
  }

  private attachDataChannel(managed: ManagedPeer, dc: RTCDataChannel): void {
    managed.dc = dc;
    dc.onopen = () => {
      managed.rtcState = 'connected';
      this.emitStatus();
    };
    dc.onclose = () => {
      if (managed.rtcState === 'connected') {
        managed.rtcState = 'closed';
      }
      this.emitStatus();
    };
    dc.onmessage = (ev) => {
      try {
        const pkt = JSON.parse(String(ev.data)) as WebRTCDataPacket;
        const s = pkt.type === 'rtc:telemetry' ? pkt.snapshot : null;
        // Only for drawing the car: checked like the server checks a car state, and named by the server.
        if (!s || !vec3(s.position) || !quat(s.rotation) || !vec3(s.velocity)) return;
        const fullSnap: PeerVehicleSnapshot = {
          peerId: managed.info.peerId,
          name: managed.info.name,
          color: managed.info.color,
          position: s.position,
          rotation: s.rotation,
          velocity: s.velocity,
          speedKmh: finite(s.speedKmh) ? Math.max(0, Math.min(400, s.speedKmh)) : 0,
          isDrifting: Boolean(s.isDrifting),
          ...(typeof s.vehicleId === 'string' && /^[a-z0-9][a-z0-9_.-]{0,63}$/.test(s.vehicleId) ? { vehicleId: s.vehicleId } : {}),
          propsSmashed: finite(s.propsSmashed) ? Math.max(0, Math.floor(s.propsSmashed)) : 0,
          seq: finite(s.seq) ? Math.floor(s.seq) : 0,
          timestamp: finite(s.timestamp) ? s.timestamp : Date.now(),
          transport: 'webrtc',
        };
        managed.rtcReceivedAt = performance.now();
        managed.lastSnapshot = fullSnap;
        this.onPeerSnapshot?.(fullSnap);
      } catch {
        // Ignore malformed RTC frame
      }
    };
  }

  private async initiatePeerConnection(managed: ManagedPeer): Promise<void> {
    // The answering side has no wait: it builds its link when the offer comes, with what it has loaded.
    await this.loadIceServers();
    if (managed.pc || this.peers.get(managed.info.peerId) !== managed) return;
    const pc = this.createPeerConnection(managed);
    if (!pc) return;
    try {
      const dc = pc.createDataChannel('telemetry', { ordered: false, maxRetransmits: 0 });
      this.attachDataChannel(managed, dc);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.sendWs({
        type: 'rtc:offer',
        roomId: this.roomId,
        targetPeerId: managed.info.peerId,
        sdp: offer,
      });
    } catch {
      managed.rtcState = 'failed';
      this.emitStatus();
    }
  }

  private async handleRtcOffer(fromPeerId: string, sdp: RTCSessionDescriptionInit): Promise<void> {
    const managed = this.peers.get(fromPeerId);
    if (!managed || this.isInitiator(managed)) return;
    // Each offer is a fresh attempt by the other side: drop any link left from an earlier one.
    this.closePeerLink(managed, 'new');
    const pc = this.createPeerConnection(managed);
    if (!pc) return;
    try {
      await pc.setRemoteDescription(new RTCSessionDescription(sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.sendWs({
        type: 'rtc:answer',
        roomId: this.roomId,
        targetPeerId: fromPeerId,
        sdp: answer,
      });
    } catch {
      managed.rtcState = 'failed';
      this.emitStatus();
    }
  }

  private async handleRtcAnswer(fromPeerId: string, sdp: RTCSessionDescriptionInit): Promise<void> {
    const managed = this.peers.get(fromPeerId);
    if (!managed?.pc) return;
    try {
      await managed.pc.setRemoteDescription(new RTCSessionDescription(sdp));
    } catch {
      managed.rtcState = 'failed';
    }
  }

  private async handleRtcIce(fromPeerId: string, candidate: RTCIceCandidateInit): Promise<void> {
    const managed = this.peers.get(fromPeerId);
    if (!managed?.pc) return;
    try {
      await managed.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      // Ignore late ICE candidates
    }
  }

  public broadcastTelemetry(snapshot: Omit<PeerVehicleSnapshot, 'peerId' | 'transport'>): void {
    // The server runs the cars and sends everyone their states.
    if (!this.localPeerId || this.authority === 'server') return;

    const rtcPacket: WebRTCDataPacket = {
      type: 'rtc:telemetry',
      snapshot: {
        ...snapshot,
        peerId: this.localPeerId,
      },
    };
    const encodedRtc = JSON.stringify(rtcPacket);

    for (const peer of this.peers.values()) {
      if (peer.dc && peer.dc.readyState === 'open') {
        try {
          peer.dc.send(encodedRtc);
        } catch {
          // The server's copy below still reaches this peer.
        }
      }
    }

    // Always to the server: it checks every car state, runs the race from them and relays them.
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.sendWs({
        type: 'ws:state',
        roomId: this.roomId,
        snapshot,
      });
    }
  }

  /** The player's newest inputs, when the server runs the cars. */
  public sendInputs(batch: InputBatchDTO): void {
    if (!this.localPeerId || this.authority !== 'server') return;
    this.sendWs({ type: 'input:frames', roomId: this.roomId, batch, simAck: this.simDecoder.latest });
  }

  private setAuthority(authority: NetAuthority): void {
    if (authority === this.authority) return;
    this.authority = authority;
    // The server runs the cars: peers have nothing to send each other directly.
    if (authority === 'server') for (const peer of this.peers.values()) this.closePeerLink(peer, 'new');
    this.onAuthorityChanged?.(authority);
  }

  /** Ask the server to run this mission as the room's next race; `ifNone`: only if nobody has picked one. */
  public selectRace(levelId: string, missionId: string, mode: RaceMode = 'race', ifNone = false): void {
    this.sendWs({ type: 'race:select', levelId, missionId, mode, ...(ifNone ? { ifNone } : {}) });
  }

  /** The race with another player as the server last sent it, and when. Cheaper than `getStatus` for every step. */
  public get duelState(): { duel: DuelStateDTO | null; receivedAt: number } {
    return { duel: this.duel, receivedAt: this.duelReceivedAt };
  }

  /** Ask a player nearby for a race. */
  public askDuel(targetPeerId: string): void {
    this.sendWs({ type: 'duel:ask', targetPeerId });
  }

  /** Answer one who asked; `busy` when the game says no by itself. */
  public answerDuel(yes: boolean, busy = false): void {
    this.sendWs({ type: 'duel:answer', yes, ...(busy ? { busy } : {}) });
  }

  /** Take the question back, or give up the race. */
  public leaveDuel(): void {
    this.sendWs({ type: 'duel:leave' });
  }

  /** Ready (or not) for the room's race; `levelId` is the city this client is driving. */
  public setRaceReady(ready: boolean, levelId: string, vehicleId?: string): void {
    this.sendWs({ type: 'race:ready', ready, levelId, ...(vehicleId ? { vehicleId } : {}) });
  }

  private sendWs(msg: WsClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private removePeer(peerId: string): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    this.closePeerLink(peer, 'closed');
    this.peers.delete(peerId);
    this.onPeerLeft?.(peerId);
  }

  private clearPeers(): void {
    for (const peerId of Array.from(this.peers.keys())) {
      this.removePeer(peerId);
    }
  }

  public dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
    if (this.rtcRetryTimer !== null) window.clearInterval(this.rtcRetryTimer);
    this.clearPeers();
    this.ws?.close();
    this.ws = null;
    this.wsState = 'disconnected';
  }
}
