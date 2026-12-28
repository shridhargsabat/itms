import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/whats-new.mjs');

describe('scripts/whats-new.mjs generator', () => {
  it('emits the manifest shape from real merge history', () => {
    const out = path.join(mkdtempSync(path.join(tmpdir(), 'whatsnew-')), 'whats-new.json');
    execFileSync('node', [SCRIPT, '--out', out, '--limit', '5'], { stdio: 'pipe' });
    // CI checks out shallow (fetch-depth 1): no merge history exists there,
    // so only the shape is asserted. A full-history checkout (local/dev,
    // deploy) must yield real merge items, newest first.
    const shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], {
      cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..'),
      encoding: 'utf8',
    }).trim() === 'true';
    const manifest = JSON.parse(readFileSync(out, 'utf8')) as {
      build: string;
      generatedAt: string;
      items: Array<{ sha: string; pr: number | null; title: string; date: string }>;
    };
    expect(manifest.build).toMatch(/^itms-[0-9a-f]{8}$/);
    expect(Number.isNaN(Date.parse(manifest.generatedAt))).toBe(false);
    expect(Array.isArray(manifest.items)).toBe(true);
    if (!shallow) expect(manifest.items.length).toBeGreaterThan(0);
    for (const item of manifest.items) {
      expect(item.sha).toMatch(/^[0-9a-f]{7,8}$/);
      expect(typeof item.pr === 'number' || item.pr === null).toBe(true);
      expect(item.title.length).toBeGreaterThan(0);
      expect(item.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    // Newest first: dates are non-increasing down the list.
    const dates = manifest.items.map((i) => i.date);
    expect(dates).toEqual([...dates].sort().reverse());
  }, 30_000);
});
