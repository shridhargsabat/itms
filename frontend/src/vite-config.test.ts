import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = resolve(rootDir, 'public');

// R3-CT-08 (#294): CSV exports (/assets/export, /tickets/export) matched the
// NetworkFirst `api-fresh` runtime rule, so an offline re-export silently
// served stale CSV (and evicted real list entries). Workbox runtimeCaching
// is first-match-wins, so a NetworkOnly export rule must precede api-fresh.
const config = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../vite.config.ts'),
  'utf8',
);

const exportRuleIdx = config.indexOf('\\/export(');
const freshIdx = config.indexOf("cacheName: 'api-fresh'");

describe('vite.config PWA runtimeCaching (R3-CT-08)', () => {
  it('has a NetworkOnly rule for /export endpoints', () => {
    expect(exportRuleIdx).toBeGreaterThan(-1);
    const ruleSlice = config.slice(exportRuleIdx, exportRuleIdx + 200);
    expect(ruleSlice).toContain("handler: 'NetworkOnly'");
    expect(ruleSlice).toContain("method: 'GET'");
  });

  it('places the export rule BEFORE the api-fresh NetworkFirst rule (first-match-wins)', () => {
    expect(exportRuleIdx).toBeGreaterThan(-1);
    expect(freshIdx).toBeGreaterThan(-1);
    expect(exportRuleIdx).toBeLessThan(freshIdx);
  });

  it('the catch-all NetworkOnly api rule still trails api-fresh', () => {
    const catchAllIdx = config.indexOf('/api\\/.*/');
    expect(catchAllIdx).toBeGreaterThan(freshIdx);
  });
});

// App icon (Opus concept-4 "Desk Agent"): manifest still lists 192/512 for
// `any` + `maskable` (same PNG, so the mark must fit the 80% safe zone —
// proven by raster sampling at generation time: farthest non-tile pixel
// r=186.7 < 204.8, all four 45px corners pure tile gradient). The rasters
// must be opaque RGB (colour type 2): transparency renders solid black on iOS.
describe('PWA app icon set', () => {
  it('manifest lists 192 and 512 for both any and maskable, splash colours unchanged', () => {
    expect(config).toContain("theme_color: '#ffcdbd'");
    expect(config).toContain("background_color: '#ffcdbd'");
    for (const [src, sizes] of [
      ['pwa-192x192.png', '192x192'],
      ['pwa-512x512.png', '512x512'],
    ] as const) {
      for (const purpose of ['any', 'maskable']) {
        expect(config).toContain(
          `{ src: '${src}', sizes: '${sizes}', type: 'image/png', purpose: '${purpose}' }`,
        );
      }
    }
  });

  it('favicon.svg is the approved 512 master, self-contained (no <text>, no external href)', () => {
    const svgPath = resolve(publicDir, 'favicon.svg');
    expect(existsSync(svgPath)).toBe(true);
    const svg = readFileSync(svgPath, 'utf8');
    expect(svg).toContain('viewBox="0 0 512 512"');
    expect(svg).toContain('<title>ITMS</title>');
    expect(svg).not.toContain('<text');
    const hrefs = [...svg.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs.every((h) => h.startsWith('#'))).toBe(true);
    // Approved palette + headline paths (Desk Agent).
    for (const token of ['#2b9fc1', '#1f8fb0', '#33162f', '#fff6f1', '#ffcdbd', 'M112 236 A144 144 0 0 1 400 236']) {
      expect(svg).toContain(token);
    }
  });

  it.each([
    ['pwa-512x512.png', 512],
    ['pwa-192x192.png', 192],
    ['apple-touch-icon.png', 180],
  ])('%s exists at %ipx, opaque RGB (PNG colour type 2)', (name, size) => {
    const path = resolve(publicDir, name);
    expect(existsSync(path)).toBe(true);
    const buf = readFileSync(path);
    expect(buf.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    expect(buf.readUInt32BE(16)).toBe(size); // IHDR width
    expect(buf.readUInt32BE(20)).toBe(size); // IHDR height
    expect(buf[25]).toBe(2); // colour type 2 = truecolour RGB, no alpha
  });

  it('index.html links the svg + png192 + apple-touch icons, theme-color untouched', () => {
    const html = readFileSync(resolve(rootDir, 'index.html'), 'utf8');
    expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />');
    expect(html).toContain('<link rel="icon" type="image/png" sizes="192x192" href="/pwa-192x192.png" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
    expect(html).toContain('<meta name="theme-color" content="#ffcdbd" />');
  });
});
