import type { NetAuthority, NetConditions } from '@metro/shared';
import { clampConditions, NET_PROFILES, NO_CONDITIONS } from '../../apps/server/src/linkConditioner';

export interface DevMpOptions {
  port: number;
  /** Browser windows to open. */
  clients: number;
  /** Headless drivers run in this process. */
  bots: number;
  roomId: string;
  levelId: string;
  /** A mission the first bot picks as the room's race, so bots race on their own. */
  race: string | null;
  /** The first bot picks cops and robbers instead. */
  pursuit: boolean;
  net: NetConditions;
  /** Who runs the cars' physics: each client its own, or the server (inputs up, states down, client prediction). */
  authority: NetAuthority;
  /** Direct WebRTC between browsers. Off by default, so every car state goes through the server and its simulated network. */
  rtc: boolean;
  /** Open the client URLs in the system browser. */
  open: boolean;
  help: boolean;
}

export const DEV_MP_USAGE = `bun run dev:mp [options]

Starts the game server and opens several game clients in one room, so
multiplayer can be tried on one machine.

  --clients N      browser windows to open (default 2)
  --bots N         headless drivers that roam the city (default 0)
  --net NAME       network profile: ${Object.keys(NET_PROFILES).join(', ')} (default lan)
  --latency MS     added round-trip latency, overrides the profile
  --jitter MS      spread of each one-way delay
  --loss PCT       car states dropped on each leg, in percent (0-95)
  --room ID        room to join (default dev-mp)
  --level ID       level the bots drive (default midtown)
  --race MISSION   have the bots pick this mission as the room's online race
                   and ready up (e.g. --race checkpoint-midtown-loop); they also ready
                   up for any race a player picks on their level
  --pursuit        have the bots pick cops and robbers and ready up (needs
                   --bots 2 or more, or players to join)
  --port N         server port (default 3000)
  --authority WHO  who runs the cars' physics: client (default; each client its
                   own, the server relays) or server (clients send inputs and
                   predict; the server runs every car and corrects them)
  --rtc            keep direct WebRTC links (they bypass the simulated network)
  --no-open        print the client URLs instead of opening them
  --help           this text
`;

/** Distinct, bright car colours for the clients, as `rrggbb`. */
export const CLIENT_COLORS = ['e8402a', '2f9ef0', '3cc46a', 'f2b51c', 'b05cf0', 'f07ab8', '25d0c8', 'ff8a2a'];

/**
 * Drops one pair of quotes around a whole argument. On Windows, `bun run`
 * hands script arguments to cmd.exe (bunfig `shell = "system"`), and they can
 * arrive still wrapped in the quotes it added: `"3"` instead of `3`.
 */
export function unquote(arg: string): string {
  const t = arg.trim();
  if (t.length >= 2 && (t[0] === '"' || t[0] === "'") && t[t.length - 1] === t[0]) return t.slice(1, -1);
  return t;
}

export function parseDevMpArgs(argv: readonly string[]): DevMpOptions {
  const opts: DevMpOptions = {
    port: 3000,
    clients: 2,
    bots: 0,
    roomId: 'dev-mp',
    levelId: 'midtown',
    race: null,
    pursuit: false,
    net: NO_CONDITIONS,
    authority: 'client',
    rtc: false,
    open: true,
    help: false,
  };
  const custom: Partial<NetConditions> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = unquote(argv[i]);
    const [flag, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    const value = (): string => {
      const v = inline ?? argv[++i];
      if (v === undefined) throw new Error(`${flag} needs a value`);
      return unquote(v);
    };
    const int = (min: number, max: number): number => {
      const raw = value();
      const n = Number(raw);
      if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${flag} must be a whole number from ${min} to ${max}, got "${raw}"`);
      return n;
    };
    switch (flag) {
      case '--clients': opts.clients = int(0, 8); break;
      case '--bots': opts.bots = int(0, 32); break;
      case '--port': opts.port = int(1, 65535); break;
      case '--room': opts.roomId = value(); break;
      case '--level': opts.levelId = value(); break;
      case '--race': opts.race = value(); break;
      case '--pursuit': opts.pursuit = true; break;
      case '--net': {
        const name = value();
        const profile = NET_PROFILES[name];
        if (!profile) throw new Error(`Unknown --net "${name}"; use one of ${Object.keys(NET_PROFILES).join(', ')}`);
        opts.net = profile;
        break;
      }
      case '--latency': custom.latencyMs = int(0, 5000); break;
      case '--jitter': custom.jitterMs = int(0, 5000); break;
      case '--loss': custom.loss = int(0, 95) / 100; break;
      case '--authority': {
        const who = value();
        if (who !== 'client' && who !== 'server') throw new Error(`--authority must be client or server, got "${who}"`);
        opts.authority = who;
        break;
      }
      case '--rtc': opts.rtc = true; break;
      case '--no-open': opts.open = false; break;
      case '--help': case '-h': opts.help = true; break;
      default: throw new Error(`Unknown option "${arg}"\n\n${DEV_MP_USAGE}`);
    }
  }
  opts.net = clampConditions({ ...opts.net, ...custom });
  return opts;
}

/** The URL a client opens: its own callsign and colour in the shared room. */
export function clientUrl(opts: Pick<DevMpOptions, 'port' | 'roomId' | 'rtc'>, index: number): string {
  const q = new URLSearchParams({
    room: opts.roomId,
    name: `Driver-${index + 1}`,
    color: CLIENT_COLORS[index % CLIENT_COLORS.length],
  });
  q.set('rtc', opts.rtc ? '1' : '0');
  return `http://localhost:${opts.port}/?${q.toString()}`;
}
