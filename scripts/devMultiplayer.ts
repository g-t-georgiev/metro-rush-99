/**
 * `bun run dev:mp`: the game server plus several clients in one room, on one
 * machine, optionally over a simulated slow or lossy network. See
 * `scripts/mp/args.ts` for the options (`bun run dev:mp --help`).
 */
import { spawn } from 'node:child_process';
import { startAppServer } from '../apps/server/src/createAppServer';
import { isConditioned } from '../apps/server/src/linkConditioner';
import { CLIENT_COLORS, clientUrl, DEV_MP_USAGE, parseDevMpArgs } from './mp/args';
import { HeadlessBot } from './mp/headlessBot';
import { parseHexColor } from '../src/network/sessionParams';

function openInBrowser(url: string): void {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '""', `"${url}"`]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  const child = spawn(cmd, args as string[], { stdio: 'ignore', detached: true, windowsVerbatimArguments: true });
  child.on('error', () => console.log(`  (could not open a browser; open ${url} yourself)`));
  child.unref();
}

async function main(): Promise<void> {
  // The Vite config loader's notice about native config loading is noise here.
  process.env.VITE_CONFIG_NATIVE_IGNORE_WARNING ??= 'true';
  let opts;
  try {
    opts = parseDevMpArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
  if (opts.help) {
    console.log(DEV_MP_USAGE);
    return;
  }

  const { server, hub } = await startAppServer(opts.port, {
    bakeAhead: true,
    realtime: { netConditions: opts.net, authority: opts.authority },
  });
  const { latencyMs, jitterMs, loss } = opts.net;
  console.log(`\nMetro Rush 99 dev:mp on http://localhost:${opts.port}  room "${opts.roomId}"`);
  console.log(
    isConditioned(opts.net)
      ? `Simulated network: +${latencyMs} ms round trip, ±${Math.round(jitterMs / 2)} ms jitter, ${Math.round(loss * 100)}% loss of car states each way`
      : 'Network: no simulated latency or loss (try --net wifi, --net mobile or --net bad)',
  );
  console.log(
    opts.authority === 'server'
      ? 'Physics: the server runs every car; clients send inputs, predict and correct'
      : 'Physics: each client runs its own car; the server relays car states',
  );
  console.log(`WebRTC between browsers: ${opts.rtc ? 'on (bypasses the simulated network)' : 'off'}\n`);

  for (let i = 0; i < opts.clients; i++) {
    const url = clientUrl(opts, i);
    console.log(`  client ${i + 1}: ${url}`);
    if (opts.open) openInBrowser(url);
  }
  if (opts.clients > 1 && opts.open) {
    console.log('\n  Browsers pause background tabs: put the windows side by side so every client keeps driving.');
  }

  const bots: HeadlessBot[] = [];
  for (let i = 0; i < opts.bots; i++) {
    const bot = new HeadlessBot({
      url: `ws://localhost:${opts.port}/ws`,
      roomId: opts.roomId,
      name: `Bot-${i + 1}`,
      color: parseHexColor(CLIENT_COLORS[(opts.clients + i) % CLIENT_COLORS.length])!,
      levelId: opts.levelId,
      seed: i + 1,
      selectRace: i === 0 ? (opts.race ?? undefined) : undefined,
      selectPursuit: i === 0 && opts.pursuit,
    });
    bot.start();
    bots.push(bot);
  }
  if (bots.length > 0) console.log(`\n  ${bots.length} headless bot${bots.length > 1 ? 's' : ''} driving on ${opts.levelId}`);
  console.log('\nCtrl+C to stop.\n');

  const shutdown = (): void => {
    for (const bot of bots) bot.stop();
    hub.dispose();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main().catch((err) => {
  console.error('dev:mp failed to start:', err);
  process.exit(1);
});
