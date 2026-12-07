import { describe, expect, test } from 'bun:test';
import {
  cloudflaredArgs,
  findQuickTunnelUrl,
  isCloudflaredProblem,
  parseTunnelArgs,
} from '../scripts/tunnel/args';

describe('bun run tunnel', () => {
  test('defaults: quick tunnel to a fresh build on port 3000', () => {
    const o = parseTunnelArgs([]);
    expect(o).toMatchObject({ port: 3000, authority: 'client', build: true, name: null, cloudflared: 'cloudflared' });
    expect(cloudflaredArgs(o)).toEqual(['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:3000']);
  });

  test('options: port, authority, no build, a named tunnel', () => {
    const o = parseTunnelArgs(['--port', '8080', '--authority', 'server', '--no-build', '--name', 'metro']);
    expect(o).toMatchObject({ port: 8080, authority: 'server', build: false, name: 'metro' });
    expect(cloudflaredArgs(o)).toEqual(['tunnel', '--no-autoupdate', 'run', '--url', 'http://127.0.0.1:8080', 'metro']);
  });

  test('bad options fail with a message', () => {
    expect(() => parseTunnelArgs(['--port', 'x'])).toThrow();
    expect(() => parseTunnelArgs(['--authority', 'peer'])).toThrow();
    expect(() => parseTunnelArgs(['--name'])).toThrow();
    expect(() => parseTunnelArgs(['--open'])).toThrow();
  });

  test('finds the quick tunnel address in cloudflared log', () => {
    const banner = '2026-12-07T17:00:00Z INF |  https://grape-river-seven-lamp.trycloudflare.com                     |';
    expect(findQuickTunnelUrl(banner)).toBe('https://grape-river-seven-lamp.trycloudflare.com');
    expect(findQuickTunnelUrl('INF Requesting new quick Tunnel on trycloudflare.com...')).toBeNull();
    expect(isCloudflaredProblem('2026-12-07T17:00:00Z ERR failed to serve tunnel connection')).toBe(true);
    expect(isCloudflaredProblem('2026-12-07T17:00:00Z INF Registered tunnel connection')).toBe(false);
  });
});
