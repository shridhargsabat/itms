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

/** Body of a single-class rule (`[data-family="opus"] .op-x { … }`). */
function ruleBody(cls: string): string {
  return css.match(new RegExp(`\\.${cls}\\s*{([^}]*)}`))?.[1] ?? '';
}

describe('opus.css safe-area insets (#468)', () => {
  it('.op-topbar clears the iOS status bar and landscape insets', () => {
    const body = ruleBody('op-topbar');
    expect(body).toContain('calc(10px + env(safe-area-inset-top))');
    expect(body).toContain('env(safe-area-inset-left)');
    expect(body).toContain('env(safe-area-inset-right)');
  });

  it('.op-main carries the bottom inset and landscape insets', () => {
    const body = ruleBody('op-main');
    expect(body).toContain('calc(96px + env(safe-area-inset-bottom))');
    expect(body).toContain('env(safe-area-inset-left)');
    expect(body).toContain('env(safe-area-inset-right)');
  });

  it('bottom-anchored surfaces carry the bottom (and top/side) insets', () => {
    // Toast area is fixed at the bottom of the viewport.
    const toast = ruleBody('op-toast-area');
    expect(toast).toContain('calc(20px + env(safe-area-inset-bottom))');
    expect(toast).toContain('env(safe-area-inset-left)');
    expect(toast).toContain('env(safe-area-inset-right)');
    // Modal wrap (the centred dialog's fixed frame) and the drawer.
    const wrap = ruleBody('op-modal-wrap');
    expect(wrap).toContain('calc(12px + env(safe-area-inset-top))');
    expect(wrap).toContain('calc(12px + env(safe-area-inset-bottom))');
    expect(wrap).toContain('env(safe-area-inset-left)');
    expect(wrap).toContain('env(safe-area-inset-right)');
    const drawer = ruleBody('op-drawer');
    expect(drawer).toContain('calc(10px + env(safe-area-inset-top))');
    expect(drawer).toContain('calc(20px + env(safe-area-inset-bottom))');
    expect(drawer).toContain('env(safe-area-inset-left)');
    expect(drawer).toContain('env(safe-area-inset-right)');
  });
});

describe('opus.css phone top-bar nav polish (QA sweep P3)', () => {
  it('nav scroller snaps with proximity so resting positions show whole items', () => {
    expect(ruleBody('op-nav')).toContain('scroll-snap-type: x proximity');
  });

  it('nav items never shrink or wrap mid-item and keep a 44px touch target', () => {
    const body = ruleBody('op-navlink');
    expect(body).toContain('flex: 0 0 auto');
    expect(body).toContain('white-space: nowrap');
    expect(body).toContain('scroll-snap-align: start');
    expect(body).toContain('min-height: var(--op-ctl)');
  });

  it('More trigger wrapper (the flex item) also snaps and does not shrink', () => {
    const body = css.match(/\.op-nav > \.op-menu-wrap\s*{([^}]*)}/)?.[1] ?? '';
    expect(body).toContain('flex: 0 0 auto');
    expect(body).toContain('scroll-snap-align: start');
  });

  it('edge fades exist for right-only, left-only, and both overflowing edges', () => {
    expect(css).toContain('.op-nav.op-nav-fade-right');
    expect(css).toContain('.op-nav.op-nav-fade-left');
    expect(css).toContain('.op-nav.op-nav-fade-left.op-nav-fade-right');
    expect(css).toContain('mask-image: linear-gradient(to right, black calc(100% - 28px), transparent)');
    expect(css).toContain('mask-image: linear-gradient(to right, transparent, black 28px)');
    expect(css).toContain(
      'mask-image: linear-gradient(to right, transparent, black 28px, black calc(100% - 28px), transparent)',
    );
  });
});
