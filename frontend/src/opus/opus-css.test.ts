import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// NOTE: resolved via fileURLToPath (not `new URL(..., import.meta.url)`)
// because Vite rewrites that pattern as a bundled-asset import.
const css = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), 'opus.css'),
  'utf8',
);
const indexCss = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../index.css'),
  'utf8',
);

/** Every style-rule selector in opus.css (at-rule preludes excluded). */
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

const DAY_GUARD =
  ':root:not(.dark):not(.theme-paper):not(.theme-console):not(.theme-bold):not(.theme-shell):not(.theme-terminal):not(.theme-clarity):not(.theme-clarity-dark):not(.ledgerly-dark):not(.ledgerly-light)[data-family="opus"]';
const DARK_GUARD =
  '.dark:not(.theme-console):not(.theme-bold):not(.theme-terminal):not(.theme-clarity):not(.theme-clarity-dark):not(.ledgerly-dark)[data-family="opus"]';

describe('opus.css family scoping', () => {
  it('scopes every selector to [data-family="opus"]', () => {
    const selectors = collectSelectors(css).filter(
      (s) => s !== 'from' && s !== 'to' && !/^\d+(?:\.\d+)?%$/.test(s),
    );
    expect(selectors.length).toBeGreaterThan(30);
    const unscoped = selectors.filter((s) => !s.includes('[data-family="opus"]'));
    expect(unscoped).toEqual([]);
  });

  it('copies the index.css light/dark guard chains verbatim plus the family attribute', () => {
    expect(css).toContain(DAY_GUARD);
    expect(css).toContain(DARK_GUARD);
    // The chains must exist in index.css too (verbatim copy, not drift).
    expect(indexCss).toContain(
      ':root:not(.dark):not(.theme-paper):not(.theme-console):not(.theme-bold):not(.theme-shell):not(.theme-terminal):not(.theme-clarity):not(.theme-clarity-dark):not(.ledgerly-dark):not(.ledgerly-light)',
    );
    expect(indexCss).toContain(
      '.dark:not(.theme-console):not(.theme-bold):not(.theme-terminal):not(.theme-clarity):not(.theme-clarity-dark):not(.ledgerly-dark)',
    );
  });

  it('re-declares the @theme accent aliases inside the family scope', () => {
    expect(css).toContain('--color-accent: var(--t-accent);');
    expect(css).toContain('--color-accent-strong: var(--t-accent-strong);');
    const lightBlock = css.match(new RegExp(DAY_GUARD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*{([^}]*)}'))?.[1] ?? '';
    expect(lightBlock).toContain('--t-accent: #5b1f52;');
    expect(lightBlock).toContain('--color-accent: var(--t-accent);');
    const darkBlock = css.match(new RegExp(DARK_GUARD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*{([^}]*)}'))?.[1] ?? '';
    expect(darkBlock).toContain('--t-accent: #ffc2b0;');
    expect(darkBlock).toContain('--color-accent: var(--t-accent);');
  });

  it('carries the prototype palette in both schemes', () => {
    expect(css).toContain('--op-field: #ffcdbd;');
    expect(css).toContain('--op-ink: #33162f;');
    expect(css).toContain('--op-accent: #5b1f52;');
    expect(css).toContain('--op-tint: #f8e9ee;');
    expect(css).toContain('--op-bg: #1c1120;');
    expect(css).toContain('--op-surface: #26182b;');
    expect(css).toContain('--op-accent: #ffc2b0;');
  });

  it('uses Instrument Sans body + Outfit display and 44px controls', () => {
    expect(css).toContain('"Instrument Sans Variable"');
    expect(css).toContain('"Outfit Variable"');
    expect(css).toContain('--op-ctl: 44px;');
    expect(css).toContain('border-radius: var(--op-radius)');
  });

  it('keeps index.css untouched by the opus family', () => {
    expect(indexCss).not.toContain('[data-family="opus"]');
    expect(indexCss).not.toContain('.op-root');
  });

  it('family chip/tab rows lay out as one inline-flex row (shared primitive rule)', () => {
    expect(css).toMatch(/\.op-choice button\s*{[^}]*display:\s*inline-flex/s);
  });
});
