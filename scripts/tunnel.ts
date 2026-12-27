/**
 * `bun run tunnel`: play-tests with friends from this machine. Builds the
 * client, starts the game server on 127.0.0.1 and opens a Cloudflare Tunnel to
 * it, then prints the public https address. See `scripts/tunnel/args.ts` for the
 * options and docs/play-test-tunnel.md for setup.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import readline from 'node:readline';
import {
  cloudflaredArgs,
  findQuickTunnelUrl,
  installHint,
  isCloudflaredProblem,
  parseTunnelArgs,
  TUNNEL_USAGE,
} from './tunnel/args';

/** The Bun running this script, so children use the same one on every platform. */
const BUN = process.execPath;

async function waitForHealth(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/healthz`);
      if (res.ok) return true;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function main(): Promise<void> {
  let opts;
  try {
    opts = parseTunnelArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
  if (opts.help) {
    console.log(TUNNEL_USAGE);
    return;
  }

  const version = spawnSync(opts.cloudflared, ['--version'], { encoding: 'utf8' });
  if (version.error || version.status !== 0) {
    console.error(`cloudflared was not found ("${opts.cloudflared}"). Install it with:\n  ${installHint(process.platform)}`);
    process.exit(1);
  }
  console.log(version.stdout.trim());

  if (opts.build) {
    console.log('\nBuilding the client (skip with --no-build)...');
    const build = spawnSync(BUN, ['run', 'build'], { stdio: 'inherit' });
    if (build.status !== 0) process.exit(build.status ?? 1);
  }

  const children: ChildProcess[] = [];
  let stopping = false;
  const stop = (code: number): void => {
    if (stopping) return;
    stopping = true;
    for (const child of children.reverse()) if (child.exitCode === null) child.kill('SIGTERM');
    setTimeout(() => process.exit(code), 1500).unref();
  };
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));

  // Local only: friends come in through the tunnel, which names each player in cf-connecting-ip.
  const server = spawn(BUN, ['apps/server/src/index.ts'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(opts.port),
      TRUST_PROXY: '1',
      NET_AUTHORITY: opts.authority,
    },
  });
  children.push(server);
  server.on('exit', (code) => {
    if (!stopping) console.error(`The game server stopped (exit ${code}).`);
    stop(code ?? 1);
  });

  if (!(await waitForHealth(opts.port, 30_000))) {
    console.error(`The game server did not answer on port ${opts.port} within 30 s.`);
    stop(1);
    return;
  }

  console.log(opts.name ? `\nStarting the named tunnel "${opts.name}"...` : '\nOpening a quick tunnel...');
  const tunnel = spawn(opts.cloudflared, cloudflaredArgs(opts), { stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(tunnel);
  tunnel.on('exit', (code) => {
    if (!stopping) console.error(`cloudflared stopped (exit ${code}).`);
    stop(code ?? 1);
  });

  let announced = false;
  const onLine = (line: string): void => {
    if (opts.verbose || isCloudflaredProblem(line)) console.log(`[cloudflared] ${line}`);
    const url = findQuickTunnelUrl(line);
    if (url && !announced) {
      announced = true;
      console.log(`\n  Send this to your friends:  ${url}\n`);
      console.log('  It changes every time the tunnel starts. Ctrl+C stops the server and the tunnel.\n');
    }
    if (opts.name && !announced && /Registered tunnel connection/.test(line)) {
      announced = true;
      console.log(`\n  Tunnel "${opts.name}" is up on the hostname you routed to it. Ctrl+C stops it.\n`);
    }
  };
  for (const stream of [tunnel.stdout, tunnel.stderr]) {
    if (stream) readline.createInterface({ input: stream }).on('line', onLine);
  }
}

void main().catch((err) => {
  console.error('tunnel:', err);
  process.exit(1);
});
