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
    const block = css.match(/html\[data-family="neu"\]\s*{([^}]*)}/)?.[1] ?? '';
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
});
