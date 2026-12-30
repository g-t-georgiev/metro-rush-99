import { readServerConfig } from './config';
import { startAppServer } from './createAppServer';
import { IceServerProvider } from './iceServers';

/** How long a shutdown waits for sockets and requests to finish before it exits anyway. */
const SHUTDOWN_GRACE_MS = 10_000;

async function main(): Promise<void> {
  const config = readServerConfig(process.env);
  const handle = await startAppServer(config.port, {
    host: config.host,
    dbPath: config.dbPath,
    trustProxy: config.trustProxy,
    bakeAhead: true,
    iceServers: new IceServerProvider(config.ice),
    realtime: { authority: config.authority, limits: config.limits, trustProxy: config.trustProxy },
  });
  console.log(
    `Metro Rush 99 server on ${config.host}:${config.port} (${config.authority} authority, up to ${config.limits.maxConnections} players)`,
  );

  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal}: draining players and shutting down`);
    const force = setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS);
    force.unref();
    void handle.close().then(() => process.exit(0));
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

main().catch((err) => {
  console.error('Failed to start Metro Rush 99 server:', err);
  process.exit(1);
});
