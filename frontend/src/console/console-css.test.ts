import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// NOTE: fileURLToPath resolution (not `new URL(..., import.meta.url)`)
// because Vite rewrites that pattern as a bundled-asset import.
const css = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), './console.css'),
  'utf8',
);

describe('console.css chip layout', () => {
  it('lays chip content out as one centred row (inline-flex) so icon+label+badge never stack', () => {
    // Regression: .con-chip had no display, so the block lucide <svg> took its
    // own line at the pill top-left and the label/badge centred below it
    // (Onboarding/Masters tabs rendered ~50px tall, glass was 36px).
    expect(css).toMatch(/\[data-family="console"\] \.con-chip \{[^}]*display: inline-flex; align-items: center; justify-content: center; gap: 6px;/);
    expect(css).toMatch(/\[data-family="console"\] \.con-chip svg \{ flex-shrink: 0; \}/);
    expect(css).toMatch(/\.con-chip \{[^}]*min-height: 36px;/);
  });
});
