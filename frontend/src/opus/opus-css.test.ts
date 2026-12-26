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

  it('masters (F9b) tab selected state + table scroll region are opus-scoped', () => {
    expect(css).toMatch(/\[data-family="opus"\] \.op-choice button\[aria-selected="true"\]/);
    expect(css).toMatch(/\[data-family="opus"\] \.op-mst-tblscroll\s*{[^}]*overflow-x:\s*auto/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-mst-tag\s*{[^}]*white-space:\s*nowrap/s);
  });

  it('settings (F9c) redirect row + secret eye keep 44px targets and min-width 0 (no mobile overflow)', () => {
    expect(css).toMatch(/\[data-family="opus"\] \.op-set-redirectinput\s*{[^}]*flex:\s*1/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-set-input\s*{[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-set-eye\s*{[^}]*width:\s*44px/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-set-panel\s*{[^}]*box-sizing:\s*border-box/s);
    // Shared ThemeManager modal must stay visible: its panel carries
    // .liquid-glass-panel (display:none under opus) — the later equal-
    // specificity .modal-panel display:flex re-show is load-bearing.
    expect(css).toMatch(/\[data-family="opus"\] \.modal-panel\s*{[^}]*display:\s*flex/s);
    const hideIdx = css.indexOf('[data-family="opus"] .liquid-glass-panel');
    const showIdx = css.lastIndexOf('[data-family="opus"] .modal-panel');
    expect(showIdx).toBeGreaterThan(hideIdx);
    // SSO switch keyboard focus must be visible on the track (WCAG 2.4.7):
    // the real input is 1px/clipped, so focus-visible on the input must
    // outline its adjacent .op-set-switch sibling (mirrors calm.css:183).
    expect(css).toContain(
      '[data-family="opus"] .op-set-switchinput:focus-visible + .op-set-switch { outline: 2px solid var(--op-focus); outline-offset: 2px; }',
    );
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

describe('opus.css phone bottom tab bar (#485)', () => {
  it('tab bar is fixed bottom with safe-area padding + ::before paint at ≤640px only', () => {
    expect(ruleBody('op-tabbar')).toContain('display: none');
    const media640 = css.slice(css.indexOf('@media (max-width: 640px)'));
    expect(media640).toMatch(/\.op-tabbar\s*{[^}]*position:\s*fixed[^}]*bottom:\s*0[^}]*z-index:\s*50/s);
    expect(media640).toContain('calc(6px + env(safe-area-inset-bottom, 0px))');
    expect(media640).toContain('env(safe-area-inset-left)');
    expect(media640).toContain('.op-tabbar::before');
    expect(media640).toMatch(/\.op-tabbar::before\s*{[^}]*height:\s*env\(safe-area-inset-bottom/s);
    // Top strip hidden at the same breakpoint (only one Primary visible).
    expect(media640).toMatch(/\.op-nav\s*{[^}]*display:\s*none/s);
  });

  it('tabs are ≥44px with nowrap labels and accent active state; sheet rows ≥44px', () => {
    const tab = ruleBody('op-tab');
    expect(tab).toContain('min-height: var(--op-ctl)');
    expect(tab).toContain('font-size: 12px');
    expect(css).toMatch(/\.op-tab span\s*{[^}]*white-space:\s*nowrap/s);
    expect(css).toMatch(/\.op-tab\.on\s*{[^}]*color:\s*var\(--op-accent\)[^}]*font-weight:\s*600/s);
    expect(ruleBody('op-sheet-row')).toContain('min-height: var(--op-ctl)');
    expect(ruleBody('op-sheet')).toContain('max-height: 80dvh');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*{\s*\[data-family="opus"\] \.op-tab\s*{\s*transition:\s*none/s);
  });

  it('clearance: main bottom padding + toast offset clear the bar; bar stays below menus/drawers', () => {
    const media640 = css.slice(css.indexOf('@media (max-width: 640px)'));
    expect(media640).toContain('calc(84px + env(safe-area-inset-bottom, 0px))');
    expect(media640).toMatch(/\.op-toast-area\s*{[^}]*bottom:\s*calc\(84px/s);
    const barZ = Number(css.match(/\.op-tabbar\s*{[^}]*position:\s*fixed[^}]*z-index:\s*(\d+)/s)?.[1] ?? NaN);
    expect(barZ).toBeLessThan(80);
    expect(css).toMatch(/\.op-sheet-scrim\s*{[^}]*z-index:\s*75/s);
  });

  it('print hides the tab bar and sheet', () => {
    const printBlock = css.match(/@media print\s*{([\s\S]*?)\n}/)?.[1] ?? '';
    expect(printBlock).toContain('[data-family="opus"] .op-tabbar');
    expect(printBlock).toContain('[data-family="opus"] .op-sheet');
  });
});

/** WCAG 2.x relative-luminance contrast ratio for a #rrggbb colour. */
function contrastRatio(fgHex: string, bgHex: string): number {
  const lum = (hex: string): number => {
    const channel = (i: number): number => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  };
  const [hi, lo] = [lum(fgHex), lum(bgHex)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

describe('opus.css a11y polish (QA baseline D1+D2)', () => {
  it('light quiet token clears 4.5:1 on the worst-case peach hero band (D1)', () => {
    // First --op-soft / --op-field occurrences are the light tokens; the
    // hero date (.op-quiet on .op-today > header) sits on --op-field.
    const soft = css.match(/--op-soft:\s*(#[0-9a-f]+)/i)?.[1] ?? '';
    const field = css.match(/--op-field:\s*(#[0-9a-f]+)/i)?.[1] ?? '';
    expect(field).toBe('#ffcdbd');
    expect(contrastRatio(soft, field)).toBeGreaterThanOrEqual(4.5);
    // The other light surfaces .op-quiet sits on must stay AA too.
    expect(contrastRatio(soft, '#fff6f1')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(soft, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(soft, '#f8e9ee')).toBeGreaterThanOrEqual(4.5);
    // Dark soft token is untouched (fix darkens light only).
    const softs = [...css.matchAll(/--op-soft:\s*(#[0-9a-f]+)/gi)].map((m) => m[1].toLowerCase());
    expect(softs).toEqual(['#6d4f66', '#c3a6bb']);
  });

  it('brand link carries a 44px hit area while the logo box stays 36px (D2)', () => {
    const brand = ruleBody('op-brand');
    expect(brand).toContain('min-width: var(--op-ctl)');
    expect(brand).toContain('min-height: var(--op-ctl)');
    expect(ruleBody('op-logo')).toContain('width: 36px');
  });

  it('Find input itself is 44px tall, not just its wrapper (D2)', () => {
    const input = css.match(/\.op-find input\s*{([^}]*)}/)?.[1] ?? '';
    expect(input).toContain('min-height: var(--op-ctl)');
  });

  it('choice/tab buttons carry a 44px min width (warranty "All" tab, D2)', () => {
    const btn = css.match(/\.op-choice button\s*{([^}]*)}/)?.[1] ?? '';
    expect(btn).toContain('min-width: var(--op-ctl)');
    expect(btn).toContain('min-height: var(--op-ctl)');
  });

  it('interactive chart columns carry a 44px min target height (D2)', () => {
    // Only the aria-pressed (onPick) variant is interactive; the plain
    // display column must not gain a target rule.
    const col = css.match(/\.op-column\[aria-pressed\]\s*{([^}]*)}/)?.[1] ?? '';
    expect(col).toContain('min-height: var(--op-ctl)');
  });
});

describe('opus.css reports print block (F8, #454)', () => {
  const printBlock = css.match(/@media print\s*{([\s\S]*?)\n}/)?.[1] ?? '';

  it('hides chrome (topbar, reports nav, mobile picker, tools, toasts) when printing', () => {
    expect(printBlock).toContain('[data-family="opus"] .op-topbar');
    expect(printBlock).toContain('[data-family="opus"] .op-reports-nav');
    expect(printBlock).toContain('[data-family="opus"] .op-reports-pick');
    expect(printBlock).toContain('[data-family="opus"] .op-reports-tools');
    expect(printBlock).toContain('[data-family="opus"] .op-toast-area');
    expect(printBlock).toContain('display: none !important');
  });

  it('unclips the table scroll region and flattens the finding band', () => {
    const scroll = printBlock.match(/\.op-reports-scroll\s*{([^}]*)}/)?.[1] ?? '';
    expect(scroll).toContain('overflow: visible');
    const finding = printBlock.match(/\.op-reports-finding\s*{([^}]*)}/)?.[1] ?? '';
    expect(finding).toContain('background: none');
    const table = printBlock.match(/\.op-reports table\s*{([^}]*)}/)?.[1] ?? '';
    expect(table).toContain('font-size: 10px');
    const main = printBlock.match(/\.op-main\s*{([^}]*)}/)?.[1] ?? '';
    expect(main).toContain('padding: 0');
    expect(main).toContain('max-width: none');
  });

  it('keeps the reports table scrollable in its own region on phones', () => {
    const body = ruleBody('op-reports-scroll');
    expect(body).toContain('overflow-x: auto');
    expect(css).toContain('.op-reports-scroll td:not(:first-child)');
  });
});

describe('opus.css auth/leaf block (F11, #457)', () => {
  it('scopes the pre-auth shell + card and carries safe-area padding', () => {
    expect(css).toMatch(/\[data-family="opus"\] \.op-authshell\s*{[^}]*env\(safe-area-inset-top\)/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-authshell\s*{[^}]*env\(safe-area-inset-bottom\)/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-authcard\s*{[^}]*background:\s*var\(--op-surface\)/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-authwrap\s*{[^}]*min-width:\s*0/s);
  });

  it('keeps auth inputs and the secret eye at 44px targets with min-width 0', () => {
    expect(css).toMatch(/\[data-family="opus"\] \.op-authinput\s*{[^}]*min-height:\s*var\(--op-ctl\)/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-authinput\s*{[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-secret-eye\s*{[^}]*44px/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-authinput\[aria-invalid="true"\]\s*{[^}]*var\(--op-bad\)/s);
  });

  it('centres Offline/NotFound inside the shell main without horizontal overflow', () => {
    expect(css).toMatch(/\[data-family="opus"\] \.op-center\s*{[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-center p\s*{[^}]*overflow-wrap:\s*anywhere/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-fielderr\s*{[^}]*var\(--op-bad\)/s);
  });
});

describe('opus.css portal block (F12, #458)', () => {
  it('carries the portal layout primitives scoped with min-width 0 guards', () => {
    expect(css).toMatch(/\[data-family="opus"\] \.op-p-head\s*{[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-p-rows > li\s*{[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-p-ask input\s*{[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-p-tracker li\.done\s*{[^}]*var\(--op-accent\)/s);
  });

  it('wraps long free-text values instead of forcing the page wide', () => {
    expect(css).toMatch(/\[data-family="opus"\] \.op-p-rows p\s*{[^}]*overflow-wrap:\s*anywhere/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-p-thread p\s*{[^}]*overflow-wrap:\s*anywhere/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-p-verdicts p\s*{[^}]*overflow-wrap:\s*anywhere/s);
  });
});
