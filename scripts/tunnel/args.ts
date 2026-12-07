import type { NetAuthority } from '@metro/shared';

/** `bun run tunnel`: the game server on this machine, reachable by friends through a Cloudflare Tunnel. */
export interface TunnelOptions {
  port: number;
  /** Who runs the cars' physics; `server` keeps a friend's client from cheating. */
  authority: NetAuthority;
  /** Build the client first (off with --no-build when dist/ is already current). */
  build: boolean;
  /**
   * A named tunnel set up with `cloudflared tunnel create`, for a fixed address
   * on your own domain. Null runs a quick tunnel: no account, a new random
   * https://….trycloudflare.com address each time.
   */
  name: string | null;
  /** The cloudflared program, if it is not on PATH. */
  cloudflared: string;
  /** Print cloudflared's whole log, not only its errors. */
  verbose: boolean;
  help: boolean;
}

export const TUNNEL_USAGE = `bun run tunnel [options]

Builds the game, starts the server on this machine (listening on 127.0.0.1
only) and opens a Cloudflare Tunnel to it, then prints the https address to
send to friends. No ports are opened on your router and your home IP stays
hidden: players reach Cloudflare, and cloudflared connects out from here.
Ctrl+C stops both. See docs/play-test-tunnel.md.

  --port N            local port for the server (default 3000)
  --authority NAME    client (default) or server: the server runs every car
  --no-build          serve the dist/ already built
  --name TUNNEL       run a named tunnel (fixed address on your own domain)
                      instead of a quick trycloudflare.com one
  --cloudflared PATH  the cloudflared program, if it is not on PATH
  --verbose           print cloudflared's whole log
  --help              this text
`;

export function parseTunnelArgs(argv: string[]): TunnelOptions {
  const opts: TunnelOptions = {
    port: 3000,
    authority: 'client',
    build: true,
    name: null,
    cloudflared: 'cloudflared',
    verbose: false,
    help: false,
  };
  const value = (i: number, flag: string): string => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--port': {
        const n = Number(value(i, arg));
        if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`--port must be 1-65535, got "${argv[i + 1]}"`);
        opts.port = n;
        i++;
        break;
      }
      case '--authority': {
        const a = value(i, arg);
        if (a !== 'client' && a !== 'server') throw new Error(`--authority must be client or server, got "${a}"`);
        opts.authority = a;
        i++;
        break;
      }
      case '--name':
        opts.name = value(i, arg);
        i++;
        break;
      case '--cloudflared':
        opts.cloudflared = value(i, arg);
        i++;
        break;
      case '--no-build':
        opts.build = false;
        break;
      case '--verbose':
        opts.verbose = true;
        break;
      case '--help':
      case '-h':
        opts.help = true;
        break;
      default:
        throw new Error(`Unknown option "${arg}" (try --help)`);
    }
  }
  return opts;
}

/** The arguments that start cloudflared for these options. */
export function cloudflaredArgs(opts: TunnelOptions): string[] {
  const origin = `http://127.0.0.1:${opts.port}`;
  return opts.name
    ? ['tunnel', '--no-autoupdate', 'run', '--url', origin, opts.name]
    : ['tunnel', '--no-autoupdate', '--url', origin];
}

const QUICK_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

/** The public address in a quick tunnel's log line, if this line has it. */
export function findQuickTunnelUrl(line: string): string | null {
  return QUICK_URL.exec(line)?.[0] ?? null;
}

/** A cloudflared log line worth showing without --verbose. */
export function isCloudflaredProblem(line: string): boolean {
  return /\b(ERR|FTL|error|failed)\b/i.test(line);
}

/** How to get cloudflared on this platform. */
export function installHint(platform: NodeJS.Platform): string {
  if (platform === 'win32') return 'winget install --id Cloudflare.cloudflared   (then open a new terminal)';
  if (platform === 'darwin') return 'brew install cloudflared';
  return 'see https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/';
}
