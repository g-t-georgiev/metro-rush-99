import { startAppServer } from './createAppServer';

startAppServer().catch((err) => {
  console.error('Failed to start Metro Rush 99 server:', err);
  process.exit(1);
});
