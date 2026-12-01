import 'dotenv/config';

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';
const isTsx = process.execArgv.some((arg) => arg.includes('tsx'));
const isDev = process.env.NODE_ENV === 'development' || isBun || isTsx;
const isExplicitProd = process.env.NODE_ENV === 'production';

async function boot() {
  if (isExplicitProd || !isDev) {
    const bundledPath = './dist/server.mjs';
    await import(bundledPath);
    return;
  }

  const devEntry = './apps/server/src/index.ts';
  await import(devEntry);
}

void boot().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
