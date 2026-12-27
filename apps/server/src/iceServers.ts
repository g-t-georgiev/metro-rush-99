/**
 * The STUN and TURN servers browsers use for direct WebRTC links between
 * players (`GET /api/ice-servers`). Direct links are opt-in on the client;
 * a TURN relay lets two players behind strict NATs still link up, through
 * the relay instead of each other's address.
 *
 * Configured from the environment (see `readIceConfig`):
 * - `ICE_SERVERS`: a JSON array of RTCIceServer, e.g. a provider's static
 *   TURN credentials (Metered and the like).
 * - `CLOUDFLARE_TURN_KEY_ID` + `CLOUDFLARE_TURN_KEY_TOKEN`: Cloudflare's
 *   TURN, whose credentials are short-lived, so the server mints them and
 *   hands out the current set.
 * With neither, browsers get the public STUN server only.
 */

/** One entry of RTCConfiguration.iceServers, as JSON. */
export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface IceConfig {
  /** Fixed servers from ICE_SERVERS; null when unset. */
  servers: IceServer[] | null;
  /** Cloudflare TURN key, when set. */
  cloudflare: { keyId: string; token: string } | null;
}

export const DEFAULT_ICE_SERVERS: IceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

function isIceServer(v: unknown): v is IceServer {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  const urlOk = (u: unknown) => typeof u === 'string' && /^(stun|stuns|turn|turns):/.test(u);
  const urls = s.urls;
  if (!(urlOk(urls) || (Array.isArray(urls) && urls.length > 0 && urls.every(urlOk)))) return false;
  if (s.username !== undefined && typeof s.username !== 'string') return false;
  if (s.credential !== undefined && typeof s.credential !== 'string') return false;
  return true;
}

/** Reads the ICE settings; a value that is set but malformed throws, so a bad deploy fails at start. */
export function readIceConfig(env: Record<string, string | undefined>): IceConfig {
  let servers: IceServer[] | null = null;
  const raw = env.ICE_SERVERS?.trim();
  if (raw) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('ICE_SERVERS must be a JSON array of {"urls": ..., "username"?, "credential"?}');
    }
    if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(isIceServer)) {
      throw new Error('ICE_SERVERS must be a non-empty JSON array of {"urls": "stun:…|turn:…", "username"?, "credential"?}');
    }
    servers = parsed.map((s) => ({ urls: s.urls, ...(s.username ? { username: s.username } : {}), ...(s.credential ? { credential: s.credential } : {}) }));
  }
  const keyId = env.CLOUDFLARE_TURN_KEY_ID?.trim();
  const token = env.CLOUDFLARE_TURN_KEY_TOKEN?.trim();
  if (Boolean(keyId) !== Boolean(token)) {
    throw new Error('Set both CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_KEY_TOKEN, or neither');
  }
  return { servers, cloudflare: keyId && token ? { keyId, token } : null };
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

/** How long minted Cloudflare credentials last; they are renewed at half this. */
const CLOUDFLARE_TTL_SEC = 24 * 3600;

/** Hands out the ICE servers, minting and caching Cloudflare TURN credentials when configured. */
export class IceServerProvider {
  private minted: IceServer[] | null = null;
  private mintedAt = 0;
  private inflight: Promise<IceServer[] | null> | null = null;
  /** After a failed mint, wait a minute before asking Cloudflare again. */
  private retryAfter = 0;

  constructor(
    private readonly config: IceConfig,
    private readonly fetchFn: FetchLike = fetch as unknown as FetchLike,
    private readonly now: () => number = Date.now,
  ) {}

  /** True when a TURN relay is configured (not only STUN). */
  public get hasRelay(): boolean {
    return Boolean(this.config.cloudflare) || (this.config.servers ?? []).some((s) => [s.urls].flat().some((u) => u.startsWith('turn')));
  }

  public async get(): Promise<IceServer[]> {
    const fixed = this.config.servers;
    const minted = this.config.cloudflare ? await this.cloudflareServers() : null;
    if (minted && fixed) return [...fixed, ...minted];
    return minted ?? fixed ?? DEFAULT_ICE_SERVERS;
  }

  private async cloudflareServers(): Promise<IceServer[] | null> {
    const fresh = this.minted && this.now() - this.mintedAt < (CLOUDFLARE_TTL_SEC * 1000) / 2;
    if (fresh) return this.minted;
    if (this.now() >= this.retryAfter) {
      this.inflight ??= this.mint().finally(() => {
        this.inflight = null;
      });
    }
    // A failed renewal keeps handing out the last set while it is still valid.
    const got = this.inflight ? await this.inflight : null;
    if (!got) this.retryAfter = Math.max(this.retryAfter, this.now() + 60_000);
    return got ?? (this.minted && this.now() - this.mintedAt < CLOUDFLARE_TTL_SEC * 1000 ? this.minted : null);
  }

  private async mint(): Promise<IceServer[] | null> {
    const cf = this.config.cloudflare!;
    try {
      const res = await this.fetchFn(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(cf.keyId)}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${cf.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ttl: CLOUDFLARE_TTL_SEC }),
        },
      );
      if (!res.ok) {
        console.warn(`[ice] Cloudflare TURN credentials failed: HTTP ${res.status}`);
        return null;
      }
      const body = (await res.json()) as { iceServers?: unknown };
      const list = Array.isArray(body.iceServers) ? body.iceServers.filter(isIceServer) : [];
      if (list.length === 0) return null;
      this.minted = list;
      this.mintedAt = this.now();
      return list;
    } catch (err) {
      console.warn('[ice] Cloudflare TURN credentials failed:', err instanceof Error ? err.message : err);
      return null;
    }
  }
}
