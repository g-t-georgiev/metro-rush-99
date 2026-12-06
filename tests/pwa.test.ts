import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { InstallHost, InstallPrompt, runsInstalled } from '../src/pwa/installPrompt';

const root = path.resolve(import.meta.dir, '..');
const publicDir = path.join(root, 'public');

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

function pngSize(file: string): [number, number] {
  const b = fs.readFileSync(file);
  expect(b.subarray(1, 4).toString('ascii')).toBe('PNG');
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe('web app manifest', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(publicDir, 'manifest.webmanifest'), 'utf8')) as {
    name: string;
    short_name: string;
    start_url: string;
    scope: string;
    display: string;
    icons: ManifestIcon[];
    shortcuts: Array<{ url: string }>;
  };

  test('has what browsers need to offer an install', () => {
    expect(manifest.name).toBe('Metro Rush 99');
    expect(manifest.short_name.length).toBeLessThanOrEqual(12);
    expect(['fullscreen', 'standalone']).toContain(manifest.display);
    // Relative, so the same file works at the site root and under a Pages preview path.
    for (const url of [manifest.start_url, manifest.scope, ...manifest.icons.map((i) => i.src), ...manifest.shortcuts.map((s) => s.url)]) {
      expect(url.startsWith('/')).toBe(false);
    }
  });

  test('every icon exists at the size it claims, with 192, 512 and a maskable one', () => {
    for (const icon of manifest.icons) {
      const file = path.join(publicDir, icon.src);
      expect(fs.existsSync(file)).toBe(true);
      if (icon.type === 'image/png') {
        const [w, h] = pngSize(file);
        expect(`${w}x${h}`).toBe(icon.sizes);
      }
    }
    const png = manifest.icons.filter((i) => i.type === 'image/png');
    expect(png.some((i) => i.sizes === '192x192')).toBe(true);
    expect(png.some((i) => i.sizes === '512x512' && i.purpose === 'any')).toBe(true);
    expect(png.some((i) => i.purpose === 'maskable')).toBe(true);
  });

  test('the game page links the manifest and the home-screen icon', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain('href="/icons/apple-touch-icon.png"');
    expect(fs.existsSync(path.join(publicDir, 'icons/apple-touch-icon.png'))).toBe(true);
    expect(html).toMatch(/<meta name="theme-color"/);
  });
});

describe('install prompt', () => {
  function fakeHost(displayMode: string | null = null) {
    const handlers = new Map<string, (e: Event) => void>();
    const host: InstallHost = {
      addEventListener: (type, fn) => void handlers.set(type, fn),
      matchMedia: (q) => ({ matches: displayMode !== null && q.includes(displayMode) }),
    };
    return { host, fire: (type: string, e: Event) => handlers.get(type)?.(e) };
  }

  function offer(outcome: 'accepted' | 'dismissed') {
    let prevented = false;
    let prompted = 0;
    const e = {
      preventDefault: () => {
        prevented = true;
      },
      prompt: async () => {
        prompted++;
      },
      userChoice: Promise.resolve({ outcome, platform: 'web' }),
    } as unknown as Event;
    return { e, prevented: () => prevented, prompted: () => prompted };
  }

  test('keeps the browser offer, shows it once, and reports the choice', async () => {
    const { host, fire } = fakeHost();
    const p = new InstallPrompt(host);
    const seen: string[] = [];
    p.subscribe(() => seen.push(p.getState()));
    expect(p.getState()).toBe('unavailable');
    expect(await p.promptInstall()).toBe(false);

    const o = offer('accepted');
    fire('beforeinstallprompt', o.e);
    expect(o.prevented()).toBe(true); // no browser mini-infobar: the game shows its own button
    expect(p.getState()).toBe('available');
    expect(await p.promptInstall()).toBe(true);
    expect(o.prompted()).toBe(1);
    expect(p.getState()).toBe('unavailable'); // an offer can be shown only once

    fire('appinstalled', new Event('appinstalled'));
    expect(p.getState()).toBe('installed');
    expect(seen).toEqual(['available', 'unavailable', 'installed']);
  });

  test('a dismissed offer is used up', async () => {
    const { host, fire } = fakeHost();
    const p = new InstallPrompt(host);
    fire('beforeinstallprompt', offer('dismissed').e);
    expect(await p.promptInstall()).toBe(false);
    expect(p.getState()).toBe('unavailable');
  });

  test('started as an app, there is nothing to install', () => {
    expect(runsInstalled(fakeHost('fullscreen').host)).toBe(true);
    expect(runsInstalled(fakeHost('standalone').host)).toBe(true);
    expect(runsInstalled(fakeHost().host)).toBe(false);
    expect(runsInstalled({ addEventListener() {}, navigator: { standalone: true } })).toBe(true);
    expect(new InstallPrompt(fakeHost('standalone').host).getState()).toBe('installed');
    expect(new InstallPrompt(null).getState()).toBe('unavailable');
  });
});
