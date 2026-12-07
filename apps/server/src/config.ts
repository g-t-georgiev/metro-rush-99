import path from 'node:path';
import type { NetAuthority } from '@metro/shared';
import { DEFAULT_HUB_LIMITS, HubLimits } from './RealtimeHub';
import { IceConfig, readIceConfig } from './iceServers';

/** Everything a deployed server reads from its environment (roadmap 3.8). */
export interface ServerConfig {
  port: number;
  /**
   * The address to listen on: every interface by default (a container or
   * host), or `127.0.0.1` when only a local tunnel should reach the server.
   */
  host: string;
  /** The SQLite file: races, leaderboards, ghosts. Put it on a persistent volume. */
  dbPath: string;
  /** Who runs the cars' physics: each client its own (the default), or the server. */
  authority: NetAuthority;
  limits: HubLimits;
  /** Behind a host's proxy: client addresses come from its forwarding headers. */
  trustProxy: boolean;
  /** STUN/TURN for players' opt-in direct WebRTC links (`iceServers.ts`). */
  ice: IceConfig;
}

function int(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`Expected a whole number from ${min} to ${max}, got "${raw}"`);
  }
  return n;
}

function flag(raw: string | undefined): boolean {
  return raw !== undefined && ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

/**
 * Reads the server's settings from environment variables, with the local
 * defaults when unset. A value that is set but makes no sense throws, so a
 * misconfigured deploy fails at start rather than running half right.
 *
 * PORT, HOST, DATA_DIR, NET_AUTHORITY (client|server), TRUST_PROXY,
 * MAX_CONNECTIONS, MAX_CONNECTIONS_PER_IP, MAX_ROOMS, MAX_ROOM_PEERS,
 * ICE_SERVERS, CLOUDFLARE_TURN_KEY_ID, CLOUDFLARE_TURN_KEY_TOKEN.
 */
export function readServerConfig(env: Record<string, string | undefined>, cwd = process.cwd()): ServerConfig {
  const authority = env.NET_AUTHORITY?.trim() || 'client';
  if (authority !== 'client' && authority !== 'server') {
    throw new Error(`NET_AUTHORITY must be "client" or "server", got "${authority}"`);
  }
  const dataDir = env.DATA_DIR?.trim() || path.resolve(cwd, 'data');
  const d = DEFAULT_HUB_LIMITS;
  return {
    port: int(env.PORT, 3000, 1, 65535),
    host: env.HOST?.trim() || '0.0.0.0',
    dbPath: path.join(dataDir, 'metro_rush.sqlite'),
    authority,
    trustProxy: flag(env.TRUST_PROXY),
    ice: readIceConfig(env),
    limits: {
      ...d,
      maxConnections: int(env.MAX_CONNECTIONS, d.maxConnections, 1, 100_000),
      maxConnectionsPerIp: int(env.MAX_CONNECTIONS_PER_IP, d.maxConnectionsPerIp, 1, 10_000),
      maxRooms: int(env.MAX_ROOMS, d.maxRooms, 1, 10_000),
      maxPeersPerRoom: int(env.MAX_ROOM_PEERS, d.maxPeersPerRoom, 1, d.maxPeersPerRoom),
    },
  };
}
