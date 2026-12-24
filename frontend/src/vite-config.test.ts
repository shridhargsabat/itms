import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
