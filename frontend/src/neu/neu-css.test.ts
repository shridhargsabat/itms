import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// NOTE: resolved via fileURLToPath (not `new URL(..., import.meta.url)`)
// because Vite rewrites that pattern as a bundled-asset import.
const css = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), 'neu.css'),
  'utf8',
);

/** Every style-rule selector in neu.css (at-rule preludes excluded). */
function collectSelectors(source: string): string[] {
  const noComments = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors: string[] = [];
  const stack: string[] = [];
  let buf = '';
  for (const ch of noComments) {
    if (ch === '{') {
      const prelude = buf.split(';').pop()?.trim() ?? '';
      buf = '';
      if (prelude.startsWith('@')) {
        stack.push('at');
      } else {
        prelude.split(',').map((s) => s.trim()).filter(Boolean).forEach((s) => selectors.push(s));
        stack.push('rule');
      }
    } else if (ch === '}') {
      stack.pop();
      buf = '';
    } else {
      buf += ch;
    }
  }
  return selectors;
}

/** The day guard chain copied verbatim from index.css, plus the family
    attribute. Its class-level specificity is (0,12,0) — one more than the
    glass-accent block it must beat (0,11,0). */
const DAY_GUARD =
  ':root:not(.dark):not(.theme-paper):not(.theme-console):not(.theme-bold):not(.theme-shell):not(.theme-terminal):not(.theme-clarity):not(.theme-clarity-dark):not(.ledgerly-dark):not(.ledgerly-light)[data-family="neu"]';

/** selector→body rules (comments stripped). */
function collectRules(source: string): { selector: string; body: string }[] {
  const noComments = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...noComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].trim(),
    body: m[2],
  }));
}

/** Class-level (b) specificity: :root, each :not() arg, [attr] and .class. */
function classLevelSpecificity(selector: string): number {
  const notArgs = selector.match(/:not\(/g)?.length ?? 0;
  const rest = selector.replace(/:not\([^)]*\)/g, '');
  const attrs = rest.match(/\[[^\]]+\]/g)?.length ?? 0;
  const classes = rest.match(/\.[a-zA-Z_-]/g)?.length ?? 0;
  const pseudos = rest.match(/:[a-zA-Z-]+/g)?.length ?? 0;
  return notArgs + attrs + classes + pseudos;
}

describe('neu.css scoping', () => {
  it('scopes every selector under [data-family="neu"] (@property blocks carry no selectors)', () => {
    const selectors = collectSelectors(css);
    expect(selectors.length).toBeGreaterThan(20);
    for (const sel of selectors) {
      expect(sel, sel).toContain('[data-family="neu"]');
    }
  });

  it('never sets backdrop-filter (opaque neu surfaces, so no reduced-transparency mirror is owed)', () => {
    expect(css).not.toContain('backdrop-filter');
  });

  it('registers the one-light-source @property tokens from the mockup spec', () => {
    for (const prop of ['--neu-light-angle', '--neu-distance', '--neu-blur', '--neu-depth', '--neu-surface', '--neu-shade', '--neu-face']) {
      expect(css).toContain(`@property ${prop}`);
    }
    expect(css).toContain('--neu-surface: oklch(0.92 0.005 250)');
    expect(css).toContain('--neu-light-angle: 315deg');
    // Raised vs pressed dual-shadow stacks derived from the angle.
    expect(css).toContain('--neu-shadow-raised:');
    expect(css).toContain('--neu-shadow-pressed:');
    expect(css).toContain('sin(var(--neu-light-angle))');
  });

  it('maps the shared --t-* tokens to AA-or-better ink on the neu base', () => {
    const block = collectRules(css).find((r) => r.selector === DAY_GUARD)?.body ?? '';
    expect(block, 'guard-chain token block').toBeTruthy();
    const hex = (t: string) => block.match(new RegExp(`--t-${t}:\\s*(#[0-9a-fA-F]{6})`))?.[1] ?? '';
    const lum = (h: string) => {
      const c = [0, 2, 4].map((i) => { const v = parseInt(h.slice(1 + i, 3 + i), 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const base = hex('base');
    expect(base).toBeTruthy();
    expect(ratio(hex('primary'), base)).toBeGreaterThanOrEqual(7.0);
    expect(ratio(hex('secondary'), base)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(hex('muted'), base)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(hex('on-accent'), hex('accent'))).toBeGreaterThanOrEqual(4.5);
  });

  it('pins the mobile overflow guards (min-width:0 grid tracks)', () => {
    expect(css).toMatch(/\[data-family="neu"\] \.neu-grid2 > \.neu-sec \{[^}]*min-width: 0;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-metrics \{[^}]*minmax\(0, 1fr\)/);
  });

  it('wins the accent cascade: --t-accent/--t-accent-strong sit under the full day guard chain + family attribute', () => {
    // index.css's glass-accent block is (0,11,0); the neu token block must
    // outrank it or shared bg-accent controls render glass blue in neu.
    const accentRules = collectRules(css).filter(
      (r) => r.body.includes('--t-accent: #2e3d4a') && r.body.includes('--t-accent-strong: #22303c'),
    );
    const winner = accentRules.find((r) => r.selector === DAY_GUARD);
    expect(winner, 'accent tokens under the verbatim day guard chain + [data-family="neu"]').toBeTruthy();
    expect(classLevelSpecificity(winner?.selector ?? '')).toBeGreaterThan(11);
    for (const cls of ['dark', 'theme-paper', 'theme-console', 'theme-bold', 'theme-shell', 'theme-terminal', 'theme-clarity', 'theme-clarity-dark', 'ledgerly-dark', 'ledgerly-light']) {
      expect(DAY_GUARD).toContain(`:not(.${cls})`);
    }
  });

  it('re-declares the Tailwind --color-accent aliases inside the neu scope (root substitution freezes them otherwise)', () => {
    const winner = collectRules(css).find((r) => r.selector === DAY_GUARD);
    expect(winner?.body).toContain('--color-accent: var(--t-accent);');
    expect(winner?.body).toContain('--color-accent-strong: var(--t-accent-strong);');
  });

  it('pins the N5 mobile overflow guards (audit stacking + wrapping notif/task text)', () => {
    expect(css).toMatch(/\[data-family="neu"\] \.neu-tbl-audit \{[^}]*min-width: 0;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-tbl-audit td \{[^}]*overflow-wrap: anywhere;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-notif-row \{[^}]*min-width: 0;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-notif-title \{[^}]*overflow-wrap: anywhere;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-diff \{[^}]*overflow-wrap: anywhere;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-task-item \{[^}]*min-width: 0;/);
  });

  it('pins the N6 KB/Scan rules and the Reports bad-bg token (AA on neu-bad)', () => {
    expect(css).toMatch(/\[data-family="neu"\] \{[^}]*--neu-bad-bg: #fdecea;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-kb-body \{[^}]*overflow-wrap: anywhere;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-scan-grid \{[^}]*minmax\(0, 1fr\)/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-scan-cam \{[^}]*min-width: 0;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-scan-video \{[^}]*aspect-ratio: 4 \/ 3;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-scan-flash \{[^}]*min-width: 0;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-scan-flash\.ok \{[^}]*var\(--neu-accent-deep\)/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-scan-flash\.bad \{[^}]*var\(--neu-warn\)/);
    // bad ink on the bad-bg fill must stay AA (Reports count chip).
    const lum = (h: string) => {
      const c = [0, 2, 4].map((i) => { const v = parseInt(h.slice(1 + i, 3 + i), 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    expect(ratio('#b42318', '#fdecea')).toBeGreaterThanOrEqual(4.5);
  });

  it('pins the N7 auth-shell / center-page / login-skin rules', () => {
    expect(css).toMatch(/\[data-family="neu"\] \.neu-authshell \{[^}]*min-height: 100dvh;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-authwrap \{[^}]*min-width: 0;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-authcard \{[^}]*padding: 24px;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-auth-sub \{[^}]*overflow-wrap: anywhere;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-auth-link \{[^}]*var\(--neu-accent\)/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-spin \{[^}]*var\(--neu-accent\)/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-center \{[^}]*min-width: 0;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-center-icon\.warn \{[^}]*var\(--neu-warn\)/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-center-icon\.accent \{[^}]*var\(--neu-accent-deep\)/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-center p \{[^}]*overflow-wrap: anywhere;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-login-pwinput \{[^}]*padding-right: 44px;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-notice \{[^}]*overflow-wrap: anywhere;/);
    expect(css).not.toContain('@keyframes');
  });

  it('lays chip content out as one centred row (inline-flex) so icon+label+badge never stack', () => {
    // Regression: .neu-chip had no display, so the block lucide <svg> took its
    // own line at the pill top-left and the label/badge centred below it
    // (Onboarding/Masters tabs rendered ~49px tall, glass was 36px).
    expect(css).toMatch(/\[data-family="neu"\] \.neu-chip \{[^}]*display: inline-flex; align-items: center; justify-content: center; gap: 6px;/);
    expect(css).toMatch(/\[data-family="neu"\] \.neu-chip svg \{ flex-shrink: 0; \}/);
    expect(css).toMatch(/\.neu-chip \{[^}]*min-height: 36px;/);
  });
});
