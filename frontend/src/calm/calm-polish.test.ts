import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

describe('calm.css P1 polish invariants', () => {
  // NOTE: fileURLToPath resolution (not `new URL(..., import.meta.url)`)
  // because Vite rewrites that pattern as a bundled-asset import.
  const css = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), './calm.css'),
    'utf8',
  );

  it('scopes the shared accent tokens to the calm family (teal, not glass indigo)', () => {
    expect(css).toContain('html[data-family="calm"]');
    expect(css).toContain('--t-accent: #0f6b5c;');
    expect(css).toContain('--t-accent-strong: #0b5548;');
    expect(css).toContain('--t-on-accent: #ffffff;');
  });

  it('re-skins the hard-coded liquid-glass primary gradient inside calm only', () => {
    expect(css).toContain('[data-family="calm"] .liquid-glass-btn-primary { background: var(--calm-accent);');
    // The override must stay calm-scoped: no bare (unscoped) primary rule here.
    expect(css).not.toMatch(/(^|\n)\.liquid-glass-btn-primary \{/);
  });

  it('lets mobile ticket cards shrink below min-content (no 390px page overflow)', () => {
    expect(css).toContain('max-width: 100%; min-width: 0; box-sizing: border-box;');
    expect(css).toMatch(/\.calm-card \{[^}]*width: 100%; max-width: 100%; min-width: 0; box-sizing: border-box;/);
    expect(css).toMatch(/\.calm-main \{[^}]*box-sizing: border-box;/);
  });

  it('lets the dashboard 2-col grid shrink below min-content (no 390px overflow with data)', () => {
    // .calm-sec grid items must be min-width:0 or the 1fr track sizes to the
    // rowline buttons' full (un-ellipsized) ticket-title min-content and the
    // page scrolls horizontally with data (QA: sw 464 vs cw 390 at 390px).
    expect(css).toContain('[data-family="calm"] .calm-grid2 > .calm-sec { min-width: 0; }');
    // Rowline title spans shrink inside their flex row (audit rows included).
    expect(css).toMatch(/\.calm-rowline \.t \{[^}]*min-width: 0; \}/);
  });

  it('scopes the P2-E pre-auth/center rules under the calm family (no unscoped .calm-*)', () => {
    expect(css).toContain('[data-family="calm"] .calm-authshell {');
    expect(css).toContain('[data-family="calm"] .calm-authcard {');
    expect(css).toContain('[data-family="calm"] .calm-center {');
    // Every P2-E selector line starts with the family scope (or a keyframes/
    // media wrapper), never a bare .calm-* rule that would leak into glass.
    const p2e = css.slice(css.indexOf('P2-E additions'));
    expect(p2e).not.toMatch(/(^|\n)\.(calm|liquid)-/);
    // Status pills keep nowrap; only detail chips wrap (unchanged by P2-E).
    expect(css).toMatch(/\.calm-pill \{[^}]*white-space: nowrap;/);
  });

  it('lays chip content out as one centred row (inline-flex) so icon+label+badge never stack', () => {
    // Regression: .calm-chip had no display, so the block lucide <svg> took its
    // own line at the pill top-left and the label/badge centred below it
    // (Onboarding/Masters tabs rendered ~51px tall, glass was 36px).
    expect(css).toMatch(/\[data-family="calm"\] \.calm-chip \{[^}]*display: inline-flex; align-items: center; justify-content: center; gap: 6px;/);
    expect(css).toMatch(/\[data-family="calm"\] \.calm-chip svg \{ flex-shrink: 0; \}/);
    expect(css).toMatch(/\.calm-chip \{[^}]*min-height: 36px;/);
  });
});
