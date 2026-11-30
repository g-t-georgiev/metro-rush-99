import 'dotenv/config';

const isProd =
  process.env.NODE_ENV === 'production' || Boolean(process.env.K_SERVICE);

async function boot() {
  if (isProd) {
    const bundledPath = './dist/server.mjs';
    await import(bundledPath);
    return;
  }

  try {
    const devEntry = './apps/server/src/index.ts';
    await import(devEntry);
  } catch (err) {
    // Fallback when invoked directly with `node server.ts` without tsx or NODE_ENV=production
    const bundledPath = './dist/server.mjs';
    try {
      await import(bundledPath);
    } catch {
      console.error('Failed to start server:', err);
      process.exit(1);
    }
  }
}

void boot();
