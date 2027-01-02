import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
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
const opusMotionCss = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../motion/opus-motion.css'),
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

  it('Outfit is scoped to brand/titles/heroes only (D1, DECISION-D1-D4)', () => {
    // Kept (brand + page titles + heroes):
    expect(css).toMatch(/\.op-brand-name\s*{[^}]*"Outfit Variable"/s);
    expect(css).toMatch(/\.op-page-head h1\s*{[^}]*"Outfit Variable"/s);
    expect(css).toMatch(/\.op-kb-hero h2\s*{[^}]*"Outfit Variable"/s);
    // Removed (person/device/app/report names etc. inherit Instrument Sans):
    for (const sel of ['.op-holder > h2', '.op-asset-part h3', '.op-warr-group-head h2', '.op-ppl-name', '.op-apps-name', '.op-apps-group h2', '.op-kb-card-title', '.op-reports-panel h2', '.op-cmdb-roottitle']) {
      const body = css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*{([^}]*)}'))?.[1] ?? '';
      expect(body, sel).not.toContain('Outfit Variable');
      expect(body, sel).not.toBe('');
    }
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

  it('choice rows wrap inside dialogs/drawers but stay single-line scrollers elsewhere (D1)', () => {
    // Dialog form choices (e.g. CMDB "Link configuration item") carry 2-4 long labels
    // that clipped horizontally at 390px under the default hidden scroller.
    for (const surface of ['op-modal', 'op-drawer']) {
      const body = css.match(new RegExp(`\\.${surface} \\.op-choice[^{]*{([^}]*)}`))?.[1] ?? '';
      expect(body, `.${surface} .op-choice`).toContain('flex-wrap: wrap');
      expect(body, `.${surface} .op-choice`).toContain('overflow-x: visible');
    }
    // Default .op-choice unchanged: page-level tab rows rely on the
    // single-line hidden scroller.
    const base = css.match(/\[data-family="opus"\] \.op-choice\s*{([^}]*)}/)?.[1] ?? '';
    expect(base).toContain('overflow-x: auto');
    expect(base).not.toContain('flex-wrap');
  });

  it('masters (F9b) tab selected state + table scroll region are opus-scoped', () => {
    expect(css).toMatch(/\[data-family="opus"\] \.op-choice button\[aria-selected="true"\]/);
    expect(css).toMatch(/\[data-family="opus"\] \.op-mst-tblscroll\s*{[^}]*overflow-x:\s*auto/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-mst-tag\s*{[^}]*white-space:\s*nowrap/s);
  });

  it('masters tab strip wraps onto a second row instead of clipping at 1280px (PR #520 round 2)', () => {
    // Gate t_2c24c5ae: at 1280px the old single-line scroller measured
    // scrollWidth 1242 > clientWidth 1178 and cut "Ticket Templates" mid-word
    // with no scroll cue. The strip rule itself must wrap with a row gap and
    // must not hide overflow — a bare selector grep would pass on the old CSS.
    const body = css.match(/\[data-family="opus"\] \.op-mst-tabs\s*{([^}]*)}/)?.[1] ?? '';
    expect(body, '.op-mst-tabs strip rule').toContain('flex-wrap: wrap');
    expect(body, '.op-mst-tabs strip rule').toContain('row-gap: 8px');
    expect(body, '.op-mst-tabs strip rule').toContain('overflow-x: visible');
    expect(body, '.op-mst-tabs strip rule').not.toContain('overflow-x: auto');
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
  it('.op-topbar clears the iOS status bar; landscape insets live on the shared page gutter', () => {
    const body = ruleBody('op-topbar');
    expect(body).toContain('calc(10px + env(safe-area-inset-top))');
    // Inline padding moved to .op-topbar-inner (shared page container,
    // audit #20) — pinned in the audit #20 block below.
    expect(body).not.toContain('max(4vw');
  });

  it('.op-main carries the bottom inset and landscape insets', () => {
    // First .op-main match is the combined .op-topbar-inner/.op-main rule.
    const shared = ruleBody('op-main');
    expect(shared).toContain('env(safe-area-inset-left)');
    expect(shared).toContain('env(safe-area-inset-right)');
    expect(css).toContain('padding-block: 24px calc(96px + env(safe-area-inset-bottom))');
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

  // F1 (QA t_6bf024ad): the More trigger wrapper used to be a flex item
  // INSIDE the .op-nav scroller (snapped, unshrinkable) — at scrolling
  // widths it sat clipped past the scroller's visible edge. It now lives
  // in the pinned .op-nav-more slot outside the scroller: flex:none so
  // the slot never shrinks, with a divider at the strip's right seam.
  it('pinned More slot sits outside the scroller and never shrinks (F1)', () => {
    const body = css.match(/\.op-nav-more\s*{([^}]*)}/)?.[1] ?? '';
    expect(body).toContain('flex: none');
    expect(body).toContain('border-left: 1px solid var(--op-line)');
    expect(body).toContain('padding-left: 12px');
    expect(css).not.toMatch(/\.op-nav\s*>\s*\.op-menu-wrap/);
  });

  // Top-nav More menu showed nothing: the menu rendered absolute inside
  // .op-nav (overflow-x:auto ⇒ overflow-y computes to auto, 44px clip), so
  // it was clipped and un-hit-testable. OpusMenu now portals it to <body>
  // as position:fixed — pin that contract in CSS: fixed (never absolute),
  // z-index above the sticky top bar (40), viewport-capped height.
  it('op-menu is fixed at z>=60 with a viewport-capped height (portal escape from .op-nav clip)', () => {
    const body = css.match(/\.op-menu\s*{([^}]*)}/)?.[1] ?? '';
    expect(body).toMatch(/position:\s*fixed/);
    expect(body).not.toMatch(/position:\s*absolute/);
    const z = Number(body.match(/z-index:\s*(\d+)/)?.[1] ?? 0);
    expect(z).toBeGreaterThanOrEqual(60);
    expect(body).toContain('max-height: calc(100dvh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom))');
    expect(body).toContain('overflow-y: auto');
  });

  // R7 (parity Card C, supersedes audit #5): inactive nav links are regular
  // weight; semibold only on the active item, so the active state reads at
  // a glance. The desktop More <button> shares .op-navlink metrics — not
  // the inherited 16px an inline `font: inherit` imposed. The button reset
  // lives in CSS so the .on tint is not defeated inline.
  it('inactive navlinks are regular weight and the active item is semibold (R7); More shares metrics', () => {
    expect(ruleBody('op-navlink')).toContain('font-weight: 400');
    expect(ruleBody('op-navlink.on')).toContain('font-weight: 600');
    expect(css).not.toMatch(/\.op-p-bar \.op-navlink\.on\s*{[^}]*font-weight/s);
    expect(css).toMatch(/button\.op-navlink\s*{[^}]*border:\s*0[^}]*background:\s*transparent[^}]*cursor:\s*pointer[^}]*font-family:\s*inherit/s);
    const rowOn = css.match(/\.op-menu-row\.on\s*{([^}]*)}/)?.[1] ?? '';
    expect(rowOn).toContain('background: var(--op-hover)');
    expect(rowOn).toContain('font-weight: 600');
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
    // ::before extends BELOW the bar box (top: 100%) by env + headroom —
    // iOS standalone's layout viewport bottom sits ~59pt above the
    // physical bottom, so an in-box strip (old bottom: 0) left a page-bg
    // band under both the bar and the sheet.
    expect(media640).toMatch(/\.op-tabbar::before\s*{[^}]*top:\s*100%[^}]*height:\s*calc\(env\(safe-area-inset-bottom/s);
    // Canvas paint carries both fixed bottom surfaces to the physical
    // bottom. Workspace-scoped; the portal shell gets its OWN surface
    // scale redeclared on html (#ffffff / #143026 dark) — never the
    // workspace surface. Keyed off the STATIC data-opus-shell attribute
    // the shells set on <html> at mount (workspace/portal), never
    // :has(): WebKit's dynamic :has() invalidation is unreliable at
    // first paint, so the :has()-keyed html paint left the canvas
    // transparent and the band under the tab bar took the body --op-bg.
    expect(media640).toMatch(/\[data-family="opus"\]\[data-opus-shell\]\s*{[^}]*background:\s*var\(--op-surface\)/s);
    expect(media640).toMatch(/\[data-family="opus"\]\[data-opus-shell="portal"\]\s*{[^}]*--op-surface:\s*#ffffff[^}]*background:\s*var\(--op-surface\)/s);
    expect(media640).toMatch(/\.dark\[data-family="opus"\]\[data-opus-shell="portal"\]\s*{[^}]*--op-surface:\s*#143026/s);
    // Nothing needed at first paint inside the ≤640px block may rely on
    // :has() — the old html :has rules are GONE from this block (the
    // --op-bg body-overscroll :has pair further down the file is a
    // separate, non-first-paint surface and stays pinned below).
    const phoneBlock = css.slice(
      css.indexOf('@media (max-width: 640px)'),
      css.indexOf('@media (prefers-reduced-motion: reduce)', css.indexOf('@media (max-width: 640px)')),
    );
    expect(phoneBlock).not.toContain(':has(');
    expect(phoneBlock).toContain('[data-opus-shell="portal"]');
    // NO .op-sheet::before: the sheet scrolls (overflow-y:auto), which
    // clips a below-box pseudo — round-1's sheet extension painted
    // nothing and added dead scrollable overflow (pixel-proved scrim
    // grey below the raised sheet). The canvas paint above covers the
    // sheet's band. Re-adding the pseudo must fail this test.
    expect(css).not.toContain('.op-sheet::before');
    // Top strip hidden at the same breakpoint (only one Primary visible).
    expect(media640).toMatch(/\.op-nav\s*{[^}]*display:\s*none/s);
  });

  it('tabs are ≥44px with nowrap labels and accent active state; sheet tiles are a 2-column ≥56px grid with a drag zone', () => {
    const tab = ruleBody('op-tab');
    expect(tab).toContain('min-height: var(--op-ctl)');
    expect(tab).toContain('font-size: 12px');
    expect(css).toMatch(/\.op-tab span\s*{[^}]*white-space:\s*nowrap/s);
    expect(css).toMatch(/\.op-tab\.on\s*{[^}]*color:\s*var\(--op-accent\)[^}]*font-weight:\s*600/s);
    // Sheet: 2-column tile grid (was single-column rows). Tiles clear the
    // 44px touch floor at 56px and carry the accent-tint active state that
    // matches .op-tab.on; the sheet itself keeps the 80dvh scroll fallback.
    const grid = ruleBody('op-sheet-grid');
    expect(grid).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))');
    expect(grid).toContain('gap: 8px');
    const tile = ruleBody('op-sheet-tile');
    expect(tile).toContain('min-height: 56px');
    expect(tile).toContain('border: 1px solid var(--op-line)');
    expect(tile).toContain('border-radius: 14px');
    expect(tile).toContain('background: var(--op-surface)');
    expect(css).toMatch(/\.op-sheet-tile:active\s*{[^}]*background:\s*var\(--op-hover\)/s);
    expect(css).toMatch(
      /\.op-sheet-tile\.on\s*{[^}]*background:\s*var\(--op-tint\)[^}]*border-color:\s*var\(--op-accent\)[^}]*color:\s*var\(--op-accent\)/s,
    );
    expect(ruleBody('op-sheet')).toContain('max-height: 80dvh');
    expect(ruleBody('op-sheet')).toContain('overflow-y: auto');
    expect(ruleBody('op-sheet')).toContain('calc(10px + env(safe-area-inset-bottom, 0px))');
    // Drag-to-dismiss is scoped to the handle + header zone only, and the
    // sheet's snap-back transition is dropped while a drag is live.
    expect(ruleBody('op-sheet-dragzone')).toContain('touch-action: none');
    expect(ruleBody('op-sheet-dragging')).toContain('transition: none');
    expect(ruleBody('op-sheet-group')).toContain('margin: 8px 0 4px');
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
    expect(contrastRatio(soft, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(soft, '#f8e9ee')).toBeGreaterThanOrEqual(4.5);
    // Workspace light+dark, then portal light+dark (t_ff6dc5af scope).
    const softs = [...css.matchAll(/--op-soft:\s*(#[0-9a-f]+)/gi)].map((m) => m[1].toLowerCase());
    expect(softs).toEqual(['#6d4f66', '#c3a6bb', '#4b6b5e', '#a3c5b5']);
    // Portal soft clears AA on the mint field band too (4.69:1 measured).
    expect(contrastRatio('#4b6b5e', '#b9f2d3')).toBeGreaterThanOrEqual(4.5);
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

describe('opus.css shared page container (audit #20)', () => {
  it('defines the one content measure --op-page-max', () => {
    expect(css).toContain('--op-page-max: 1244px');
  });

  it('caps .op-topbar-inner and .op-main with the SAME box (cap + gutter)', () => {
    expect(css).toMatch(
      /\[data-family="opus"\] \.op-topbar-inner,\s*\[data-family="opus"\] \.op-main\s*{[^}]*max-width:\s*calc\(var\(--op-page-max\) \+ 2 \* max\(4vw, 16px, env\(safe-area-inset-left\), env\(safe-area-inset-right\)\)\)/s,
    );
    const shared = ruleBody('op-main');
    expect(shared).toContain('margin-inline: auto');
    expect(shared).toContain(
      'padding-inline: max(4vw, 16px, env(safe-area-inset-left), env(safe-area-inset-right))',
    );
    expect(shared).not.toContain('1360px');
  });

  it('.op-topbar-inner is the flex row the header used to be', () => {
    const inner = ruleBody('op-topbar-inner');
    expect(inner).toContain('display: flex');
    expect(inner).toContain('align-items: center');
  });

  it('narrow pages keep their measures but never centre themselves', () => {
    // Left edges must match every other page (audit #20: Scan 208,
    // Notifications 384, Account 496 vs 98 elsewhere at 1440px).
    for (const [cls, measure] of [
      ['op-notif', '672px'],
      ['op-acct', '448px'],
      ['op-scan', '1024px'],
      ['op-set', '672px'],
    ] as const) {
      const body = ruleBody(cls);
      expect(body, cls).toContain(`max-width: ${measure}`);
      expect(body, cls).not.toContain('margin: 0 auto');
      expect(body, cls).not.toContain('margin-inline: auto');
    }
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

  it('portal scope redefines the mint/forest tokens in light and dark, workspace untouched', () => {
    expect(css).toMatch(/\[data-family="opus"\] \.op-portal\s*{[^}]*--op-field:\s*#b9f2d3/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-portal\s*{[^}]*--op-ink:\s*#0d3a2b/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-portal\s*{[^}]*--op-radius:\s*23px/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-portal\s*{[^}]*--op-radius-lg:\s*28px/s);
    expect(css).toMatch(/\.dark\[data-family="opus"\] \.op-portal\s*{[^}]*--op-field:\s*#14503b/s);
    expect(css).toMatch(/\.dark\[data-family="opus"\] \.op-portal\s*{[^}]*--op-bg:\s*#0c1f18/s);
    expect(css).toMatch(/\.dark\[data-family="opus"\] \.op-portal\s*{[^}]*--op-accent:\s*#a5f0c9/s);
  });

  it('intentional green exception is documented at the portal token block (audit #4)', () => {
    expect(css).toContain('INTENTIONAL GREEN EXCEPTION');
    expect(css).toContain('employee');
  });

  it('portal type parity with admin Opus: Instrument Sans body, Outfit headings, shared h1 scale', () => {
    expect(css).toMatch(/\.op-portal\s*{[^}]*--t-font-body:\s*"Instrument Sans Variable"/s);
    expect(css).toMatch(/\.op-portal\s*{[^}]*font-family:\s*"Instrument Sans Variable"/s);
    expect(css).toMatch(/\.op-portal h1,\s*\[data-family="opus"\] \.op-portal h2,[^}]*"Outfit Variable"/s);
    // Same h1 size token as the admin page head (.op-page-head h1).
    expect(css).toMatch(/\.op-page-head h1\s*{[^}]*clamp\(30px, 4vw, 44px\)/s);
    // Portal inner titles follow the prototype .portal h1 (portal.css:9):
    // clamp(32px, 4.2vw, 48px) at weight 550 (D29/R26) — the hello hero
    // (.op-p-hello h1) already matches its prototype rule and stays put.
    expect(css).toMatch(/\.op-p-head h1\s*{[^}]*clamp\(32px, 4\.2vw, 48px\)[^}]*font-weight:\s*550/s);
    // Portal body font is no longer Outfit.
    expect(css).not.toMatch(/\.op-portal\s*{[^}]*--t-font-body:\s*"Outfit/s);
  });

  it('portal brand: Desk Agent tile + name visible on phone (outranks the ≤860px workspace hide)', () => {
    expect(css).toMatch(/\.op-p-logo\s*{[^}]*overflow:\s*hidden/s);
    expect(css).toMatch(/\.op-p-logo img\s*{[^}]*width:\s*100%/s);
    expect(css).toMatch(/\.op-p-bar \.op-nav\s*{[^}]*gap:\s*2px/s);
    expect(css).toMatch(/\.op-p-brand \.op-brand-name\s*{\s*display:\s*block/s);
    expect(css).toMatch(/\.op-p-brand-sub\s*{[^}]*white-space:\s*nowrap/s);
  });

  it('portal --t surface/base/input alias the portal --op tokens (no one-off greens)', () => {
    expect(css).toMatch(/\.op-portal\s*{[^}]*--t-surface:\s*var\(--op-surface\)/s);
    expect(css).toMatch(/\.dark\[data-family="opus"\] \.op-portal\s*{[^}]*--t-surface:\s*var\(--op-surface\)/s);
    expect(css).toMatch(/\.dark\[data-family="opus"\] \.op-portal\s*{[^}]*--op-surface:\s*#143026/s);
  });

  it('body overscroll resolves portal --op-bg via the html :has override, workspace untouched', () => {
    // --op-bg must be re-declared on the [data-family="opus"] ancestor while
    // :has(.op-portal) matches: the .op-portal descendant's own --op-bg never
    // inherits upward to body, so a body-only rule is a no-op (round-2 #504).
    expect(css).toMatch(/\[data-family="opus"\]:has\(\.op-portal\)\s*{\s*--op-bg:\s*#ffffff;\s*}/s);
    expect(css).toMatch(/\.dark\[data-family="opus"\]:has\(\.op-portal\)\s*{\s*--op-bg:\s*#0c1f18;\s*}/s);
    expect(css).toMatch(/\[data-family="opus"\]:has\(\.op-portal\) body\s*{\s*background:\s*var\(--op-bg\);\s*}/s);
    // The body paint rules replicate index.css's glass guard chains (+
    // [data-family="opus"]) so they outrank the glass body gradients, which
    // also match in opus mode (html has no theme-* class there).
    expect(css).toMatch(/:root:not\(\.dark\):not\(\.theme-paper\)[^}]*\[data-family="opus"\] body\s*{\s*background:\s*var\(--op-bg\);\s*}/s);
    expect(css).toMatch(/\.dark:not\(\.theme-console\)[^}]*\[data-family="opus"\] body\s*{\s*background:\s*var\(--op-bg\);\s*}/s);
    // Workspace token blocks keep white/aubergine when no portal is mounted (D2
    // white-canvas revert, DECISION-D1-D4).
    expect(css).toMatch(/^\[data-family="opus"\] \{\s*--op-bg:\s*#ffffff;/m);
    expect(css).toMatch(/\.dark\[data-family="opus"\] \{\s*--op-bg:\s*#1c1120;/m);
  });

  it('portal bar pills: hover tint, active ink pill; field-band hero and 2-col mine', () => {
    expect(css).toMatch(/\.op-p-bar \.op-navlink:hover\s*{[^}]*var\(--op-hover\)/s);
    expect(css).toMatch(/\.op-p-bar \.op-navlink\.on\s*{[^}]*background:\s*var\(--op-ink\)/s);
    expect(css).toMatch(/\.op-p-bar \.op-navlink\.on\s*{[^}]*color:\s*var\(--op-bg\)/s);
    expect(css).toMatch(/\.op-p-hello\s*{[^}]*background:\s*var\(--op-field\)/s);
    expect(css).toMatch(/\.op-p-ask\s*{[^}]*max-width:\s*760px/s);
    expect(css).toMatch(/\.op-p-ask input\s*{[^}]*height:\s*66px/s);
    expect(css).toMatch(/\.op-p-mine\s*{[^}]*grid-template-columns:\s*minmax\(0,\s*1\.2fr\) minmax\(0,\s*1fr\)/s);
    expect(css).toMatch(/\.op-p-tracker\s*{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/s);
    expect(css).toMatch(/\.op-p-covers > li\s*{[^}]*grid-template-columns:\s*140px/s);
    expect(css).toMatch(/\.op-p-rows > li\s*{[^}]*border-top:\s*1px solid var\(--op-line\)/s);
    expect(css).toMatch(/\.op-p-verdicts strong\s*{[^}]*font-size:\s*28px/s);
  });

  it('portal links read as links and phone tabs at audit size (D29/R26)', () => {
    // "See all" (and the notice link, same prototype <a> shape): ink +
    // underline per prototype, never bare accent text; visible focus ring.
    expect(css).toMatch(/\.op-p-sec-head a\s*{[^}]*color:\s*var\(--op-ink\)[^}]*text-decoration:\s*underline/s);
    expect(css).toMatch(/\.op-p-sec-head a:focus-visible\s*{[^}]*outline:\s*2px solid var\(--op-focus\)/s);
    expect(css).toMatch(/\.op-p-notice a\s*{[^}]*color:\s*var\(--op-ink\)[^}]*text-decoration:\s*underline/s);
    expect(css).toMatch(/\.op-p-notice a:focus-visible\s*{[^}]*outline:\s*2px solid var\(--op-focus\)/s);
    expect(css).not.toMatch(/\.op-p-sec-head a\s*{[^}]*var\(--op-accent\)/s);
    // Phone tab labels: 11px per the D29 smallest fix (shell labels are
    // 12px but the portal bar carries more tabs); span ellipsises per the
    // shared .op-tab span rule, so 320px cannot overflow.
    expect(css).toMatch(/\.op-p-tabbar \.op-tab span\s*{[^}]*font-size:\s*11px/s);
  });

  it('one portal container: bar, home sections and inner pages share the --op-p-pad gutter with no centred cap (audit #21)', () => {
    // The jump: home/bar sat at x=72 (5vw of 1440) while inner pages added
    // the base .op-main auto-margin around a 1240px cap on top of the same
    // padding — 100px at 1440, worse on wider screens. One container means
    // every portal surface keys its inline padding to the single --op-p-pad
    // token and inner pages carry no max-width/auto-margin centering.
    expect(css).toMatch(/--op-p-pad:\s*max\(5vw,\s*16px\)/s);
    expect(css).toMatch(/\.op-p-bar\s*{[^}]*var\(--op-p-pad\)/s);
    expect(css).toMatch(/\.op-p-hello\s*{[^}]*padding:[^;}]*var\(--op-p-pad\)/s);
    expect(css).toMatch(/\.op-p-mine\s*{[^}]*padding:[^;}]*var\(--op-p-pad\)/s);
    expect(css).toMatch(/\.op-portal \.op-p-main\s*{[^}]*padding:\s*28px var\(--op-p-pad\) 96px;[^}]*max-width:\s*none;[^}]*margin-inline:\s*0/s);
    expect(css).not.toMatch(/\.op-p-main[^{]*{[^}]*max-width:\s*1240px/s);
    expect(css).toMatch(/\.op-p-main\.flush\s*{[^}]*max-width:\s*none/s);
  });
});

/** First two token blocks only: `[data-family="opus"] {…}` (light) and
 *  `.dark[data-family="opus"] {…}` (dark) — the --op-* palette lives there. */
function opusTokenBlocks(): { light: Record<string, string>; dark: Record<string, string> } {
  const pick = (from: number): Record<string, string> => {
    const body = css.slice(css.indexOf('{', from) + 1, css.indexOf('}', from));
    const out: Record<string, string> = {};
    for (const m of body.matchAll(/(--op-[a-z0-9-]+):\s*(#[0-9a-f]{3,8}|[^;]+);/gi)) out[m[1]] = m[2].trim().toLowerCase();
    return out;
  };
  return {
    light: pick(css.indexOf('[data-family="opus"] {')),
    dark: pick(css.indexOf('.dark[data-family="opus"] {')),
  };
}

describe('opus.css F13 completeness audits (#459)', () => {
  it('every fixed/sticky opus surface carries a safe-area inset (scrims exempt: no content to protect)', () => {
    const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const offenders: string[] = [];
    for (const m of noComments.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
      const selector = m[1].trim();
      const body = m[2];
      if (!/position:\s*(fixed|sticky)/.test(body)) continue;
      if (!selector.includes('[data-family="opus"]')) continue;
      if (/scrim/.test(selector)) continue;
      if (!body.includes('env(safe-area-inset-')) offenders.push(selector);
    }
    expect(offenders).toEqual([]);
  });

  it('no native select / date input / window.confirm anywhere under src/opus (non-test sources)', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const walk = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)],
      );
    const banned = [
      /<select[\s>]/,
      /type\s*=\s*["']date["']/,
      /window\.confirm\s*\(/,
      /\.confirm\s*\(/,
    ];
    const hits: string[] = [];
    for (const file of walk(dir)) {
      if (!/\.(ts|tsx)$/.test(file) || /\.test\.(ts|tsx)$/.test(file)) continue;
      const src = readFileSync(file, 'utf8');
      for (const re of banned) if (re.test(src)) hits.push(`${file} :: ${re}`);
    }
    expect(hits).toEqual([]);
  });

  it('token audit vs prototype workspace palette: parity except documented deviations (D2 white canvas)', () => {
    // Prototype: styles/workspace.css (light-dark pairs) + base.css
    // (good/warn/bad). Deviations (documented, shipped F1/D1; D2 of
    // DECISION-D1-D4 reverts the former cream field to prototype white):
    //  - light --op-bg #ffffff now equals the prototype (D2 revert)
    //  - light --op-soft #6d4f66 vs prototype #75566f (D1 AA fix: 4.44→≈5:1
    //    on the peach --op-field hero band; pinned by the D1 test above)
    //  - dark --op-s1 #e796d3 (the prototype violet) equals --op-data so the
    //    primary chart colour is one lilac-plum per theme (audit #25)
    // Portal scoping is audited in the portal-block describe below: the
    // mint palette lives only inside the .op-portal token blocks.
    const { light, dark } = opusTokenBlocks();
    const workspace: Record<string, [string, string]> = {
      '--op-surface': ['#ffffff', '#26182b'],
      '--op-ink': ['#33162f', '#f8eaf0'],
      '--op-line': ['#eee2ea', '#3b2841'],
      '--op-line-strong': ['#cbb3c5', '#6a4d70'],
      '--op-hover': ['#fbf3f7', '#322138'],
      '--op-tint': ['#f8e9ee', '#3a2640'],
      '--op-accent': ['#5b1f52', '#ffc2b0'],
      '--op-on-accent': ['#ffffff', '#33162f'],
      '--op-info': ['#5b1f52', '#f0b8e2'],
      '--op-focus': ['#5b1f52', '#ffc2b0'],
      '--op-field': ['#ffcdbd', '#4a2440'],
      '--op-data': ['#7a2f6e', '#e796d3'],
      '--op-idle': ['#e2a5d4', '#7d4a75'],
      '--op-track': ['#f0e1eb', '#44304a'],
      '--op-s1': ['#7a2f6e', '#e796d3'],
      '--op-s2': ['#e8703a', '#e0702f'],
      '--op-s3': ['#1f8fb0', '#12a58f'],
      '--op-good': ['#0a6b1c', '#5fcb6f'],
      '--op-warn': ['#8a4b00', '#f2b04a'],
      '--op-bad': ['#b3201f', '#ff8b84'],
    };
    for (const [token, [l, d]] of Object.entries(workspace)) {
      expect(light[token], `${token} light`).toBe(l);
      expect(dark[token], `${token} dark`).toBe(d);
    }
    expect(light['--op-bg']).toBe('#ffffff');
    expect(dark['--op-bg']).toBe('#1c1120');
    expect(light['--op-soft']).toBe('#6d4f66');
    expect(dark['--op-soft']).toBe('#c3a6bb');
    expect(light['--op-radius']).toBe('12px');
    expect(light['--op-radius-lg']).toBe('20px');
    expect(light['--op-ctl']).toBe('44px');
    // Portal (F12) now adopts the prototype portal.css mint palette INSIDE
    // the .op-portal scope only (t_ff6dc5af conscious reversal of the F12
    // pin); the workspace blocks above keep the peach palette verbatim.
    expect(css).toMatch(/\[data-family="opus"\] \.op-portal\s*{[^}]*--op-ink:\s*#0d3a2b/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-portal\s*{[^}]*--op-field:\s*#b9f2d3/s);
    expect(css).toMatch(/\.dark\[data-family="opus"\] \.op-portal\s*{[^}]*--op-surface:\s*#143026/s);
  });

  it('contrast AA ≥4.5:1 on every text pair in both schemes (badges/feedback incl.)', () => {
    const { light, dark } = opusTokenBlocks();
    const textPairs: Array<[string, string]> = [
      ['--op-ink', '--op-bg'], ['--op-ink', '--op-surface'], ['--op-ink', '--op-tint'],
      ['--op-ink', '--op-field'], ['--op-ink', '--op-hover'],
      ['--op-soft', '--op-bg'], ['--op-soft', '--op-surface'], ['--op-soft', '--op-tint'],
      ['--op-soft', '--op-field'], ['--op-soft', '--op-hover'],
      ['--op-on-accent', '--op-accent'], ['--op-on-accent', '--op-accent-strong'],
      ['--op-accent', '--op-surface'], ['--op-accent', '--op-bg'], ['--op-accent', '--op-tint'],
      ['--op-accent-strong', '--op-surface'],
      ['--op-info', '--op-surface'], ['--op-info', '--op-tint'],
      ['--op-good', '--op-surface'], ['--op-good', '--op-tint'],
      ['--op-warn', '--op-surface'], ['--op-warn', '--op-tint'],
      ['--op-bad', '--op-surface'], ['--op-bad', '--op-tint'],
      ['--op-data', '--op-surface'],
    ];
    for (const [scheme, tokens] of [['light', light], ['dark', dark]] as const) {
      for (const [fg, bg] of textPairs) {
        expect(contrastRatio(tokens[fg], tokens[bg]), `${scheme} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('chart series colours are graphical-only (background/stroke) and clear 3:1 on surface', () => {
    const { light, dark } = opusTokenBlocks();
    for (const [scheme, tokens] of [['light', light], ['dark', dark]] as const) {
      for (const fg of ['--op-s1', '--op-s2', '--op-s3']) {
        expect(contrastRatio(tokens[fg], tokens['--op-surface']), `${scheme} ${fg} on --op-surface`).toBeGreaterThanOrEqual(3);
      }
    }
    // Series tokens never set text colour (CSS `color:`) in opus.css.
    expect(css).not.toMatch(/color:\s*var\(--op-s[123]\)/);
    expect(css).not.toMatch(/color:\s*var\(--op-data\)/);
  });

  it('one primary chart colour per theme (audit #25): --op-s1 equals --op-data in both schemes', () => {
    const { light, dark } = opusTokenBlocks();
    // Lines/donut paint with --op-s1, bars/columns/meter with --op-data.
    // In light both are the plum #7a2f6e; dark must likewise be a single
    // lilac-plum, never violet line vs lilac bars.
    expect(light['--op-s1']).toBe(light['--op-data']);
    expect(dark['--op-s1']).toBe(dark['--op-data']);
    // The secondary stays clearly distinct from the primary, and the
    // danger tone stays distinct from both (ember warning vs red danger).
    for (const tokens of [light, dark]) {
      expect(tokens['--op-s2']).not.toBe(tokens['--op-s1']);
      expect(tokens['--op-bad']).not.toBe(tokens['--op-s2']);
      expect(tokens['--op-bad']).not.toBe(tokens['--op-s1']);
      expect(tokens['--op-bad']).not.toBe(tokens['--op-s3']);
    }
  });

  it('44px targets: every named interactive primitive carries the control height', () => {
    for (const cls of ['op-btn', 'op-navlink', 'op-tab', 'op-menu-row', 'op-find', 'op-choice button']) {
      const body = cls.includes(' ')
        ? css.match(new RegExp(`\\.${cls.split(' ')[0]} ${cls.split(' ')[1]}\\s*{([^}]*)`))?.[1] ?? ''
        : ruleBody(cls);
      expect(body, `.${cls}`).toContain('min-height: var(--op-ctl)');
    }
    expect(ruleBody('op-iconbtn')).toContain('width: var(--op-ctl)');
    expect(ruleBody('op-iconbtn')).toContain('height: var(--op-ctl)');
  });

  it('AI writing panel buttons are 44px on coarse pointers, trigger included (QA t_1fc553d0)', () => {
    // jsdom cannot evaluate (pointer: coarse), so pin the CSS text: the
    // coarse block must lift every panel button (close, mode chips, and
    // Use suggestion / Try again / Retry / Dismiss — all <button> inside
    // .op-ai-panel) plus the Sparkles trigger to the 44px control height,
    // while the fine-pointer base chip rule stays at the 36px compact height.
    const coarseBlock =
      css.match(/@media \(pointer: coarse\) \{\s*\[data-family="opus"\] \.op-ai-trigger,[^}]*\.op-ai-panel button\s*\{([^}]*)\}/s)?.[1] ??
      '';
    expect(coarseBlock, 'coarse AI trigger/panel rule').toContain('min-height: var(--op-ctl)');
    expect(coarseBlock, 'coarse AI trigger/panel rule').toContain('min-width: var(--op-ctl)');
    expect(ruleBody('op-ai-chip')).toContain('min-height: var(--op-ctl-compact)');
  });
});

describe('opus.css notifications rows (audit #11/#12)', () => {
  it('read rows are never faded by opacity; unread titles are bolder instead', () => {
    expect(css).not.toMatch(/\.op-notif-row\.is-read\s*{[^}]*opacity/s);
    expect(css).toMatch(/\.op-notif-row\.is-unread \.op-notif-title\s*{[^}]*font-weight:\s*700/s);
  });

  it('kind icons are 32px tinted circles with 18px outline glyphs', () => {
    expect(css).toMatch(/\.op-notif-icon\s*{[^}]*width:\s*32px[^}]*height:\s*32px[^}]*border-radius:\s*50%/s);
    expect(css).toMatch(/\.op-notif-icon svg\s*{[^}]*width:\s*18px[^}]*height:\s*18px/s);
    for (const tone of ['is-info', 'is-good', 'is-bad', 'is-warn', 'is-mute']) {
      expect(css, tone).toMatch(new RegExp(`\\.op-notif-icon\\.${tone}\\s*{[^}]*background:\\s*color-mix`));
    }
  });

  it('the opus view carries no emoji kind map', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(resolve(dir, 'OpusNotifications.tsx'), 'utf8');
    expect(src).not.toMatch(/KIND_ICON/);
    expect(src).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  });
});

describe('opus.css notification bell glyph (topbar)', () => {
  const dir = dirname(fileURLToPath(import.meta.url));

  it('both opus shells tag the shared bell with the op-bell hook', () => {
    for (const shell of ['OpusShell.tsx', 'OpusPortalShell.tsx']) {
      const src = readFileSync(resolve(dir, shell), 'utf8');
      expect(src, shell).toContain('<NotificationsBell className="op-bell" />');
    }
  });

  it('glyph is 24px inside the kept 44px target; badge scales to 18px/11px', () => {
    expect(css).toMatch(/\[data-family="opus"\] \.op-bell > button\s*{[^}]*width:\s*var\(--op-ctl\)[^}]*height:\s*var\(--op-ctl\)[^}]*padding:\s*0;/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-bell > button:hover\s*{[^}]*background:\s*var\(--op-hover\)/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-bell > button > svg\s*{[^}]*width:\s*24px[^}]*height:\s*24px[^}]*flex:\s*none/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-bell > button > span\s*{[^}]*min-width:\s*18px[^}]*height:\s*18px[^}]*font-size:\s*11px/s);
  });

  it('no broader .op-bell rule can leak the 24px glyph outside opus', () => {
    const bellRules = css
      .split('\n')
      .filter((l) => l.includes('.op-bell') && l.includes('{'));
    expect(bellRules.length).toBeGreaterThan(0);
    expect(bellRules.every((l) => l.startsWith('[data-family="opus"]'))).toBe(true);
  });
});

describe('opus.css custom checkbox (audit #13)', () => {
  it('20px appearance:none box, plum/peach checked via tokens, focus ring, indeterminate dash', () => {
    const base = css.match(/\[data-family="opus"\] \.op-checkbox\s*{([^}]*)}/)?.[1] ?? '';
    expect(base).toContain('appearance: none');
    expect(base).toContain('width: 20px');
    expect(base).toContain('height: 20px');
    expect(css).toMatch(/\.op-checkbox:checked\s*{[^}]*background:\s*var\(--op-accent\)/s);
    expect(css).toMatch(/\.op-checkbox:checked::after\s*{[^}]*background:\s*var\(--op-on-accent\)/s);
    expect(css).toMatch(/\.op-checkbox:indeterminate::after\s*{[^}]*background:\s*var\(--op-on-accent\)/s);
    expect(css).toMatch(/\.op-checkbox:focus-visible\s*{[^}]*outline:\s*2px solid var\(--op-focus\)/s);
    expect(css).toMatch(/\.op-checkbox:disabled\s*{[^}]*opacity:/s);
  });

  it('no native accent-color checkboxes or legacy checkbox classes remain in opus.css', () => {
    expect(css).not.toContain('accent-color');
    expect(css).not.toContain('.op-asset-check');
    expect(css).not.toContain('.op-mst-checkbox');
  });

  it('table header cells vertically centre their content (Labels baseline, audit #13)', () => {
    expect(css).toMatch(/\.op-mst-tbl th\s*{[^}]*vertical-align:\s*middle/s);
  });
});

describe('opus.css table surfaces (audit #1 P0)', () => {
  const dir = dirname(fileURLToPath(import.meta.url));

  it('has no header band in either scheme (D4: transparent --op-table-head, strong hairline)', () => {
    expect(css).toContain('--op-table-head: transparent;');
    expect(css).not.toContain('--op-table-head: #fbeae4;');
    expect(css).not.toContain('--op-table-head: #32203a;');
    // Both thead guard-chain rules separate the header with the strong line.
    expect(css.match(/background-color:\s*var\(--op-table-head\);\s*border-color:\s*var\(--op-line-strong\);/g)).toHaveLength(2);
  });

  it('table header cells are 44px tall (D28 height, DECISION-D1-D4)', () => {
    expect(css).toMatch(/\.op-tkt-table th\s*{[^}]*height:\s*44px;[^}]*padding-block:\s*4px;/s);
    expect(css).toMatch(/\.op-mst-tbl th\s*{[^}]*height:\s*44px;[^}]*padding-block:\s*4px;/s);
  });

  it('re-paints the glass hardcoded slate table washes with opus tokens in both guard chains', () => {
    // The glass Task-11 rules in index.css hardcode rgb(248 250 252 / .95)
    // light and rgb(15 23 42 / .95) dark thead washes; their guard chains
    // match under opus, so opus must outrank them by replicating the chains
    // verbatim plus [data-family="opus"].
    expect(css).toContain(`${DAY_GUARD} table thead`);
    expect(css).toContain(`${DARK_GUARD} table thead`);
    expect(css).toMatch(new RegExp(`${DAY_GUARD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} table thead[^{]*{[^}]*background-color:\\s*var\\(--op-table-head\\)`, 's'));
    expect(css).toMatch(new RegExp(`${DARK_GUARD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} table thead[^{]*{[^}]*background-color:\\s*var\\(--op-table-head\\)`, 's'));
    // Rows sit on the card/page surface, separators on --op-line, hover --op-hover.
    expect(css).toContain(`${DAY_GUARD} table tbody {`);
    expect(css).toContain(`${DARK_GUARD} table tbody {`);
    expect(css).not.toContain('rgb(15 23 42');
    expect(css).not.toContain('rgb(248 250 252');
  });

  it('clips the header inside the rounded Masters/Labels card (D4 frame kept, band dropped)', () => {
    expect(ruleBody('op-mst-tblwrap')).toContain('overflow: hidden');
    expect(ruleBody('op-mst-tblwrap')).toContain('border-radius: var(--op-radius-lg)');
  });

  it('keeps a start inset on the Reports first column and log density on Audit rows', () => {
    expect(css).toMatch(/\.op-reports th:first-child,\s*\[data-family="opus"\] \.op-reports td:first-child\s*{[^}]*padding-inline-start:\s*18px/s);
    expect(css).toMatch(/\[data-family="opus"\] \.op-audit \.op-tkt-table td\s*{[^}]*padding-top:\s*1px[^}]*padding-bottom:\s*1px/s);
  });

  it('Tickets table carries its name on aria-label, with no visible caption strip', () => {
    const src = readFileSync(resolve(dir, 'OpusTickets.tsx'), 'utf8');
    expect(src).not.toContain('<caption>Tickets</caption>');
    expect(src).toContain('<table className="op-tkt-table" aria-label="Tickets">');
    expect(css).not.toContain('.op-tkt-table caption');
  });

  it('pins the selected Choice count to the solid paired token at full opacity (audit #18)', () => {
    // Before: color inherited --op-bg at opacity 0.8 over the --op-ink pill,
    // blending to khaki (light) / blue-ish (dark). The pin fails if either
    // the token colour or the full-opacity reset is dropped.
    expect(css).toMatch(
      /\.op-choice button\[aria-pressed="true"\] small,\s*\[data-family="opus"\] \.op-choice button\[aria-selected="true"\] small\s*{[^}]*color:\s*var\(--op-bg\)[^}]*opacity:\s*1/,
    );
  });
});

describe('opus.css audit log rows (audit #27)', () => {
  const dir27 = dirname(fileURLToPath(import.meta.url));

  it('row height is composed of 1px cell padding-block + the 44px copy target', () => {
    // Cell padding itself is pinned in the audit #1 block above; the row
    // lands at ~47px only while its tallest cell content — the copy
    // button — keeps the 44px target. Drop either and rows collapse to
    // ~25px (below the 44px touch floor) with every other pin still green.
    const copy = ruleBody('op-audit-copybtn');
    expect(copy, '.op-audit-copybtn rule').toContain('min-height: 44px');
    expect(copy, '.op-audit-copybtn rule').toContain('height: 44px');
    // The button must actually carry both classes (iconbtn base = the
    // var(--op-ctl) 44px square from audit #22) or the 44px never applies.
    const icon = ruleBody('op-iconbtn');
    expect(icon, '.op-iconbtn rule').toContain('height: var(--op-ctl)');
    const src = readFileSync(resolve(dir27, 'OpusAuditLog.tsx'), 'utf8');
    expect(src).toContain('op-iconbtn op-audit-copybtn');
  });

  it('audit table cells never wrap: nowrap on td, diff cell carved back to normal (t_2aa5c398)', () => {
    // At 390 the 720px-min-width table scrolls inside its wrap, but the plain
    // Actor text ("IT Admin") wrapped onto a second line inside the 47px row.
    // Removing `white-space: nowrap` from the td rule must fail here. The
    // carve-out pins the expanded diff cell back to normal (its <pre> wraps)
    // with a selector that outranks the td rule.
    expect(css).toMatch(/\[data-family="opus"\] \.op-audit \.op-tkt-table td\s*{[^}]*white-space:\s*nowrap/s);
    expect(css).toMatch(
      /\[data-family="opus"\] \.op-audit \.op-tkt-table td\.op-audit-diffcell\s*{[^}]*white-space:\s*normal/s,
    );
    // Scoped to the audit table only — the shared dense-table td rule is untouched.
    const sharedTd = css.match(/\[data-family="opus"\] \.op-tkt-table td\s*{([^}]*)}/)?.[1] ?? '';
    expect(sharedTd, 'shared .op-tkt-table td rule').not.toContain('white-space');
  });

  it('Actor filter label stays metrically identical to its sibling labels', () => {
    // Actor/From/To labels are `.op-field > span`; Action/Target type are
    // `.op-audit-fld > label`. The audit shot had Actor sitting ~2px above
    // its siblings — that offset returns the moment either rule's
    // font metrics (or the shared 4px label gap) drift apart.
    const metrics = (selector: string) => {
      const body = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*{([^}]*)}`))?.[1] ?? '';
      return {
        size: body.match(/font-size:\s*([^;]+)/)?.[1]?.trim(),
        weight: body.match(/font-weight:\s*([^;]+)/)?.[1]?.trim(),
      };
    };
    const actor = metrics('.op-field > span');
    const sibling = metrics('.op-audit-fld > label');
    expect(actor.size, '.op-field > span font-size').toBe('14px');
    expect(sibling.size, '.op-audit-fld > label font-size').toBe(actor.size);
    expect(actor.weight, '.op-field > span font-weight').toBe('600');
    expect(sibling.weight, '.op-audit-fld > label font-weight').toBe(actor.weight);
    expect(ruleBody('op-field')).toContain('gap: 4px');
    expect(ruleBody('op-audit-fld')).toContain('gap: 4px');
  });
});

describe('opus.css Masters tab strip (audit #8)', () => {
  it('tab icons sit 8px clear of their labels', () => {
    expect(css).toMatch(/\[data-family="opus"\] \.op-mst-tabs button\s*{[^}]*gap:\s*8px/s);
  });

  it('the strip wraps inside its own row instead of overflowing or clipping the page (round 2 supersedes the round-1 scroller)', () => {
    const body = ruleBody('op-mst-tabs');
    expect(body).toContain('flex-wrap: wrap');
    expect(body).toContain('overflow-x: visible');
    expect(body).toContain('max-width: 100%');
  });

  it('R20/D21: on phone (≤640px) the strip is a single-row sideways scroller, desktop wrap untouched', () => {
    // Owner decision 2026-12-30 supersedes the round-2 wrap ON PHONE ONLY:
    // the ≤640px block must come after the base wrap rule (cascade) and turn
    // the strip into a no-wrap scroller anchored for the gliding pill, with
    // nowrap snap-aligned tabs (labels can never shrink/clip mid-word).
    const phone = css.match(
      /@media \(max-width: 640px\) \{\s*\/\*[^*]*position:relative anchors[^*]*\*\/\s*\[data-family="opus"\] \.op-mst-tabs \{([^}]*)\}/s,
    )?.[1] ?? '';
    expect(phone, 'phone .op-mst-tabs scroller rule').toContain('position: relative');
    expect(phone).toContain('flex-wrap: nowrap');
    expect(phone).toContain('overflow-x: auto');
    expect(phone).toContain('scroll-snap-type: x proximity');
    expect(css).toMatch(/\.op-mst-tabs button\s*{[^}]*white-space:\s*nowrap; scroll-snap-align:\s*start/);
    // The phone block must sit AFTER the base wrap rule so it wins at ≤640px.
    expect(css.indexOf('position: relative; flex-wrap: nowrap')).toBeGreaterThan(
      css.indexOf('[data-family="opus"] .op-mst-tabs { margin-bottom: 16px;'),
    );
    // Edge-fade masks reuse the .op-nav idiom for the Masters strip.
    expect(css).toContain('.op-mst-tabs.op-mst-fade-right');
    expect(css).toContain('.op-mst-tabs.op-mst-fade-left');
    expect(css).toContain('.op-mst-tabs.op-mst-fade-left.op-mst-fade-right');
  });
});

describe('opus.css unified semantic badge (audit #9/#10, t_56f7e924)', () => {
  const dir = dirname(fileURLToPath(import.meta.url));

  it('defines the five semantic tone pairs at the measured AA hexes in both themes', () => {
    // Every fg-on-bg pair measures ≥4.5:1 (success light 6.11:1) — pin the
    // hexes so a palette retune cannot silently drop CMDB back to ~2:1.
    // D3 (DECISION-D1-D4): neutral bg is transparent in BOTH schemes (listed
    // twice below, once per block); its fg clears AA on the surface it sits on.
    for (const token of [
      '--op-badge-neutral-bg: transparent;',
      '--op-badge-neutral-fg: #6d4f66;',
      '--op-badge-info-bg: #f3e2f0;',
      '--op-badge-info-fg: #5b1f52;',
      '--op-badge-success-bg: #def5e6;',
      '--op-badge-success-fg: #17663a;',
      '--op-badge-warning-bg: #fdeeda;',
      '--op-badge-warning-fg: #8a4b00;',
      '--op-badge-danger-bg: #fde3e1;',
      '--op-badge-danger-fg: #b3201f;',
      '--op-badge-neutral-bg: transparent;',
      '--op-badge-neutral-fg: #c3a6bb;',
      '--op-badge-info-bg: #43284a;',
      '--op-badge-info-fg: #f0b8e2;',
      '--op-badge-success-bg: #1e3a28;',
      '--op-badge-success-fg: #5fcb6f;',
      '--op-badge-warning-bg: #4a3517;',
      '--op-badge-warning-fg: #f2b04a;',
      '--op-badge-danger-bg: #3d1f22;',
      '--op-badge-danger-fg: #ff8b84;',
    ]) {
      expect(css).toContain(token);
    }
  });

  it('styles .op-badge as one pill with a rule per semantic tone (no legacy tone classes)', () => {
    expect(ruleBody('op-badge')).toContain('border-radius: 999px');
    expect(ruleBody('op-badge')).toContain('white-space: nowrap');
    for (const tone of ['neutral', 'info', 'success', 'warning', 'danger']) {
      expect(css).toMatch(new RegExp(`\\.op-badge\\.${tone}\\s*{[^}]*var\\(--op-badge-${tone}-fg\\)[^}]*var\\(--op-badge-${tone}-bg\\)`, 's'));
    }
    expect(css).not.toMatch(/\.op-badge\.(good|warn|bad|mute)\b/);
  });

  it('neutral badge is unfilled with 500 weight (D3) and zero inline padding (R1)', () => {
    expect(css).toMatch(/\.op-badge\.neutral\s*{[^}]*background:\s*var\(--op-badge-neutral-bg\)[^}]*font-weight:\s*500;/s);
    // R1: with the fill gone the pill's 10px inline padding stepped the
    // text ~8px right of its column header — the neutral tone drops it,
    // while filled tones keep the shared pill padding from .op-badge.
    expect(css).toMatch(/\.op-badge\.neutral\s*{[^}]*padding-inline:\s*0;/s);
    expect(ruleBody('op-badge')).toContain('padding: 3px 10px');
    for (const tone of ['info', 'success', 'warning', 'danger']) {
      expect(css).not.toMatch(new RegExp(`\\.op-badge\\.${tone}\\s*{[^}]*padding-inline:\\s*0`));
    }
  });

  it('info badge sits on --op-surface on tinted/selected surfaces (D33)', () => {
    expect(css).toContain('[data-family="opus"] .op-tkt-row.on .op-badge.info, [data-family="opus"] .op-tkt-card .op-badge.info, [data-family="opus"] .op-ppl-move .op-badge.info { background: var(--op-surface); }');
  });

  it('retires the five drifting badge classes from the stylesheet', () => {
    for (const dead of [
      '.op-mst-pill',
      '.op-audit-pill',
      '.op-rep-pill',
      '.op-rep-chip {',
      '.op-ppl-overdue-badge',
      '.op-cmdb-countpill',
      '.op-cmdb-depthpill',
      '.op-cmdb-relpill',
    ]) {
      expect(css).not.toContain(dead);
    }
  });

  it('keeps CMDB/Masters/Audit/Reports/People/Tickets on the shared Badge (no glass TicketBadge pill)', () => {
    const read = (f: string) => readFileSync(resolve(dir, f), 'utf8');
    for (const f of ['OpusCMDB.tsx', 'OpusMasters.tsx', 'OpusAuditLog.tsx', 'OpusReports.tsx', 'OpusOnboarding.tsx', 'OpusTickets.tsx', 'OpusLabels.tsx']) {
      const src = read(f);
      expect(src, f).not.toContain('TicketBadge');
      expect(src, f).not.toContain('op-mst-pill');
      expect(src, f).not.toContain('op-audit-pill');
      expect(src, f).not.toContain('op-rep-pill');
      expect(src, f).not.toContain('op-cmdb-countpill');
    }
    // SLA renders through Badge now, not the glass mono SlaChip pill.
    expect(read('OpusTickets.tsx')).not.toContain('<SlaChip');
    // Roles are always neutral.
    expect(read('OpusMasters.tsx')).toContain('tone="neutral"');
    // Dashboard warranty ring: out-of-cover is danger red, not teal.
    const dash = read('OpusDashboard.tsx');
    expect(dash).toContain("name: 'Out of cover'");
    expect(dash).not.toContain("color: 'var(--op-s3)' },\n                ]");
    expect(dash).toContain("value: data.warranty_cover.expired, color: 'var(--op-bad)'");
  });

  it('Scan + Settings helper text is at least 13px and errors are 14px (audit #19)', () => {
    const fontSize = (cls: string): number => {
      const body = ruleBody(cls);
      const m = body.match(/font-size:\s*(\d+)px/);
      expect(m, `.${cls} declares font-size`).toBeTruthy();
      return Number(m?.[1]);
    };
    const helpers = [
      // Settings helpers / instructions / status
      'op-set-themedesc', 'op-set-note', 'op-set-sub', 'op-set-banner', 'op-set-domainsnote',
      'op-set-redirectinput', 'op-set-saved', 'op-set-footnote',
      // Scan helpers / instructions / secondary text
      'op-scan-mono-sub', 'op-scan-offsub', 'op-scan-chip', 'op-scan-h2', 'op-scan-statlabel',
      'op-scan-statmeta', 'op-scan-target', 'op-scan-more', 'op-scan-recenth', 'op-scan-recentrow',
      'op-scan-recenttime',
    ];
    for (const cls of helpers) {
      expect(fontSize(cls), `.${cls} >= 13px`).toBeGreaterThanOrEqual(13);
    }
    // Errors (role=alert surfaces) are 14px.
    for (const cls of ['op-set-alert', 'op-scan-offerr', 'op-scan-flash']) {
      expect(fontSize(cls), `.${cls} == 14px`).toBe(14);
    }
  });
});

describe('opus.css page titles (audit #16)', () => {
  const dir2 = dirname(fileURLToPath(import.meta.url));
  const read = (f: string) => readFileSync(resolve(dir2, f), 'utf8');

  it('Reports table first column keeps an 18px start inset (matches the column padding)', () => {
    expect(css).toMatch(
      /\.op-reports th:first-child, \[data-family="opus"\] \.op-reports td:first-child \{[^}]*padding-inline-start: 18px;/,
    );
    expect(css).not.toMatch(/\.op-reports th:first-child[^{]*\{[^}]*padding-inline-start:\s*12px/);
  });

  it('Licenses savings figure is not an h1 and the old hero-head wrapper is gone', () => {
    const src = read('OpusLicenses.tsx');
    expect(src).not.toContain('<h1>\n            {savingsPending');
    expect(src).not.toContain('op-lic-head');
    expect(src).toContain('op-lic-hero-fig');
    expect(css).not.toContain('.op-lic-hero h1');
    expect(css).toContain('.op-lic-hero-fig');
    expect(css).toContain('.op-lic-savingsband');
  });

  it('Reports has no 30px sidebar h1; the shared page-head carries the title', () => {
    const src = read('OpusReports.tsx');
    expect(src).toContain('className="op-page-head"');
    expect(src).not.toContain('.op-reports-nav h1');
    expect(css).not.toContain('.op-reports-nav h1');
    expect(css).toMatch(/\.op-reports-article > header h2 \{[^}]*font-weight: 600;/);
  });
});

describe('opus.css parity residuals R16/R17/R19/R28 (post-opus verify)', () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const read = (f: string) => readFileSync(resolve(dir, f), 'utf8');

  it('R16/D14: page head is top-aligned and the h1 carries line-height 1.15', () => {
    expect(css).toMatch(/\.op-page-head\s*{[^}]*align-items:\s*flex-start;/s);
    expect(css).not.toMatch(/\.op-page-head\s*{[^}]*align-items:\s*center;/s);
    expect(css).toMatch(/\.op-page-head h1\s*{[^}]*line-height:\s*1\.15;/s);
  });

  it('R17/D16: one 1.15em icon rule inside .op-btn, outranking utilities', () => {
    expect(css).toMatch(/\[data-family="opus"\] \.op-btn svg\s*{\s*width:\s*1\.15em;\s*height:\s*1\.15em;\s*flex:\s*none;\s*}/);
  });

  it('R17/D16: Open Assets uses the assets Monitor icon, not the done check-circle', () => {
    const src = read('OpusWarranty.tsx');
    expect(src).toContain('<Monitor aria-hidden="true" /> Open Assets');
    expect(src).not.toContain('CheckCircle2');
  });

  it('R19/D18: CMDB/Settings/Account/Scan section headings are 19px/600 ink, sentence case', () => {
    for (const sel of ['.op-cmdb-panelhead h2', '.op-set-h2', '.op-acct-name', '.op-scan-h2']) {
      const body = css.match(new RegExp(`${sel.replace(/[.*+^${}()|[\]\\]/g, '\\$&')}\\s*{([^}]*)}`))?.[1] ?? '';
      expect(body, sel).toContain('font-size: 19px');
      expect(body, sel).toContain('font-weight: 600');
      expect(body, sel).not.toContain('text-transform: uppercase');
    }
    // Scan heading specifically drops the uppercase/soft-label treatment.
    expect(ruleBody('op-scan-h2')).toContain('color: var(--op-ink)');
    expect(ruleBody('op-scan-h2')).not.toContain('letter-spacing');
  });

  it('R28/D30: login inputs render placeholder + typed text at weight 400', () => {
    expect(css).toMatch(/\.op-authinput\s*{[^}]*font-weight:\s*400;/s);
    // The 600 field LABEL stays — only the input itself normalises.
    expect(ruleBody('op-authfield')).toContain('font-weight: 600');
  });
});

describe('dashboard zero-state charts (audit #15)', () => {
  it('donut track is neutral in both themes (--op-track light + dark)', () => {
    expect(css).toContain('.op-donut-track { stroke: var(--op-track); }');
    // Neutral track defined for light (#f0e1eb) and dark (#44304a).
    expect(css).toContain('--op-track: #f0e1eb;');
    expect(css).toContain('--op-track: #44304a;');
  });

  it('columns empty state is a compact ~96px message, not a tall empty plot', () => {
    expect(css).toMatch(/\.op-chart-empty \{[^}]*min-height: 96px/);
  });
});

describe('opus.css ticket detail sheet (prototype TicketDetail)', () => {
  it('sheet is the centred 660px modal with the prototype body padding', () => {
    const body = ruleBody('op-tkt-sheet');
    expect(body).toContain('width: min(660px, calc(100dvw - 24px))');
    expect(body).toContain('max-height:');
    expect(body).toContain('100dvh');
    const sheetBody = ruleBody('op-sheet-body');
    expect(sheetBody).toContain('display: grid');
    expect(sheetBody).toContain('gap: 20px');
    expect(sheetBody).toContain('padding: clamp(20px, 4vw, 36px)');
  });

  it('rec-head eyebrow (ticket number) never renders uppercase — QA t_c6dde340', () => {
    const body = ruleBody('op-tkt-rec-id');
    expect(body).toContain('color: var(--op-soft)');
    expect(body).toContain('text-transform: none');
    expect(css).not.toContain('.op-tkt-eyebrow');
  });

  it('tags/field-row/thread/link-row take the prototype values, scoped under the sheet', () => {
    expect(css).toMatch(/\.op-tkt-sheet \.op-tkt-tags \{[^}]*gap: 4px 14px/);
    expect(ruleBody('op-tkt-field-row')).toContain('gap: 12px');
    expect(css).toMatch(/\.op-tkt-sheet \.thread li \{[^}]*grid-template-columns: 1fr auto;[^}]*padding: 12px;[^}]*background: var\(--op-tint\)/s);
    expect(css).toMatch(/\.op-tkt-sheet \.thread li\.ours \{[^}]*border: 1px solid var\(--op-line\)/);
    expect(ruleBody('op-tkt-thread-body')).toContain('grid-column: 1 / -1');
    expect(ruleBody('op-tkt-thread-body')).toContain('white-space: pre-line');
    expect(ruleBody('op-tkt-link-row')).toContain('padding: 8px 4px');
    expect(ruleBody('op-tkt-link-row')).toContain('border-bottom: 1px solid var(--op-line)');
    expect(css).toMatch(/button\.op-tkt-link-row:hover \{ background: var\(--op-hover\)/);
    expect(css).toMatch(/\.op-tkt-rec-head \{[^}]*padding-inline-end: 44px/);
  });
});

describe('opus.css control heights (audit #22)', () => {
  const dir3 = dirname(fileURLToPath(import.meta.url));
  const readSrc = (rel: string) => readFileSync(resolve(dir3, rel), 'utf8');

  it('defines the one height scale: 44 default / 36 compact / 12 radius', () => {
    expect(css).toContain('--op-ctl: 44px;');
    expect(css).toContain('--op-ctl-compact: 36px;');
    expect(css).toContain('--op-radius: 12px;');
    // Compact buttons are token-driven, not per-call inline heights.
    const compact = css.match(/\.op-btn\.compact\s*{([^}]*)}/)?.[1] ?? '';
    expect(compact).toContain('min-height: var(--op-ctl-compact)');
  });

  it('shared Select/DatePicker triggers take the 44px/12px standard (portal excluded)', () => {
    // Hook classes are rendered by the shared components (additive only —
    // other families keep their own trigger metrics).
    expect(readSrc('../components/Select.tsx')).toContain('select-trigger');
    // QA #538: the coarse-pointer combobox INPUT (not just the button
    // trigger) must carry select-trigger — its class line is the one with
    // select-combo — or it misses this rule (and the compact toolbar tier
    // below) and falls back to the base 8px input radius.
    const selectSrc = readSrc('../components/Select.tsx');
    const comboLine = selectSrc.split('\n').find((l) => l.includes('select-combo')) ?? '';
    expect(comboLine, 'combobox input class line').toContain('select-trigger');
    expect(readSrc('../components/DatePicker.tsx')).toContain('date-trigger');
    for (const hook of ['select-trigger', 'date-trigger']) {
      const rule = css.match(
        new RegExp(`:not\\(\\.op-portal\\) \\.${hook}[^{]*{([^}]*)}`),
      )?.[1] ?? '';
      expect(rule, `.${hook} workspace rule`).toContain('min-height: var(--op-ctl)');
      expect(rule, `.${hook} workspace rule`).toContain('border-radius: var(--op-radius)');
    }
  });

  it('Masters toolbar is one compact row: search + selects + action at 36px/12px', () => {
    expect(readSrc('../components/MasterToolbar.tsx')).toContain('master-search');
    const row = css.match(/\.master-toolbar \.master-search,\s*\[data-family="opus"\] \.op-root:not\(\.op-portal\) \.master-toolbar \.select-trigger,\s*\[data-family="opus"\] \.op-root:not\(\.op-portal\) \.master-toolbar \.op-mst-cta\s*{([^}]*)}/)?.[1] ?? '';
    expect(row, 'master-toolbar compact row rule').toContain('height: var(--op-ctl-compact)');
    expect(row, 'master-toolbar compact row rule').toContain('min-height: var(--op-ctl-compact)');
    expect(row, 'master-toolbar compact row rule').toContain('border-radius: var(--op-radius)');
    // Search uses the text-field style (surface + strong border), not the
    // tinted filled style the selects keep.
    const search = css.match(/\.master-toolbar \.master-search\s*{([^}]*)}/)?.[1] ?? '';
    expect(search).toContain('background: var(--op-surface)');
    expect(search).toContain('border: 1px solid var(--op-line-strong)');
    expect(search).not.toContain('var(--op-tint)');
    // The Masters primary actions carry the toolbar hook class.
    const masters = readSrc('OpusMasters.tsx');
    expect(masters.match(/op-mst-cta/g)?.length).toBeGreaterThanOrEqual(4);
    expect(masters).not.toMatch(/minHeight:\s*3[26]/);
  });

  it('login/auth submits are the standard 44px primary; Google radius joins the 12px scale', () => {
    const submit = css.match(/\.op-auth-submit\s*{([^}]*)}/)?.[1] ?? '';
    expect(submit).toContain('height: var(--op-ctl)');
    expect(submit).toContain('min-height: var(--op-ctl)');
    expect(submit).toContain('border-radius: var(--op-radius)');
    // Inline radius on the shared Google button needs the scoped override.
    expect(css).toMatch(/\.op-login-google\s*{[^}]*border-radius:\s*var\(--op-radius\) !important/);
    const login = readFileSync(resolve(dir3, '../views/login/skins/OpusLogin.tsx'), 'utf8');
    expect(login).toContain('op-auth-submit');
    expect(login).toContain('op-login-google');
    expect(readSrc('OpusPasswordFlow.tsx')).toContain('op-auth-submit');
  });

  it('audit #29: opus login theme button/menu use opus tokens; dark Google is Google filled-dark', () => {
    const themeBtn = css.match(/\.op-login-theme-btn\s*{([^}]*)}/)?.[1] ?? '';
    expect(themeBtn, 'opus login theme button rule').toContain('background: var(--op-surface)');
    expect(themeBtn).toContain('color: var(--op-ink)');
    expect(themeBtn).toContain('width: var(--op-ctl)');
    expect(themeBtn).toContain('height: var(--op-ctl)');
    expect(css).toMatch(/\.op-login-theme-menu\s*{[^}]*background:\s*var\(--op-surface\)/);
    expect(css).toMatch(/\.op-login-theme-item\.on\s*{[^}]*background:\s*var\(--op-tint\)/);
    // Google filled-dark variant (bg/text/border per Google branding),
    // scoped to opus-dark only so opus-light keeps the white button.
    const darkGoogle = css.match(/\.dark\[data-family="opus"\] \.op-login-google\s*{([^}]*)}/)?.[1] ?? '';
    expect(darkGoogle, 'opus-dark Google rule').toContain('background: #131314 !important');
    expect(darkGoogle).toContain('color: #e3e3e3 !important');
    expect(darkGoogle).toContain('border-color: #8e918f !important');
    // The shared menu only takes the opus branch on the opus family.
    const menuSrc = readFileSync(resolve(dir3, '../components/LoginThemeMenu.tsx'), 'utf8');
    expect(menuSrc).toContain("info.family === 'opus'");
    expect(menuSrc).toContain('op-login-theme-btn');
    expect(menuSrc).toContain('op-login-theme-menu');
  });

  it('no opus view reintroduces inline 32/36px button heights (compact class instead)', () => {
    for (const f of ['OpusMasters.tsx', 'OpusKnowledgeBase.tsx', 'OpusRequests.tsx', 'OpusOnboarding.tsx']) {
      expect(readSrc(f), f).not.toMatch(/minHeight:\s*3[26]/);
    }
    // Table sort buttons and the tickets recent-search chip sit on the
    // compact tier token, not a one-off 32px.
    expect(css).not.toMatch(/\.op-(mst|tkt)-sortbtn\s*{[^}]*min-height:\s*32px/);
    expect(ruleBody('op-tkt-chip')).toContain('min-height: var(--op-ctl-compact)');
  });

  it('scan "End run" button sits on the compact tier (was 32px)', () => {
    // .op-scan-endbtn is a secondary header action → compact tier; its 12px
    // radius comes from the shared .op-btn rule.
    const endbtn = css.match(/\.op-scan-endbtn\s*{([^}]*)}/)?.[1] ?? '';
    expect(endbtn, '.op-scan-endbtn rule').toContain('min-height: var(--op-ctl-compact)');
    expect(endbtn, '.op-scan-endbtn rule').not.toContain('32px');
    expect(ruleBody('op-btn')).toContain('border-radius: var(--op-radius)');
  });

  it('overdue-chip dismiss button sits on the compact tier (was 32px)', () => {
    // Compact tier target; the circular dismiss glyph keeps its 50% radius
    // (not a 12px control corner).
    const dismiss = css.match(/\.op-tkt-overdue-chip button\s*{([^}]*)}/)?.[1] ?? '';
    expect(dismiss, '.op-tkt-overdue-chip button rule').toContain('min-height: var(--op-ctl-compact)');
    expect(dismiss, '.op-tkt-overdue-chip button rule').toContain('min-width: var(--op-ctl-compact)');
    expect(dismiss, '.op-tkt-overdue-chip button rule').toContain('border-radius: 50%');
    expect(dismiss, '.op-tkt-overdue-chip button rule').not.toContain('32px');
  });

  it('portal section head tracks the control-height token (was a 46px literal)', () => {
    const secHead = css.match(/\.op-p-sec-head\s*{([^}]*)}/)?.[1] ?? '';
    expect(secHead, '.op-p-sec-head rule').toContain('min-height: var(--op-ctl)');
    expect(secHead, '.op-p-sec-head rule').not.toContain('46px');
  });
});

describe('opus.css dashboard KPI tiles + header row (audit #28)', () => {
  it('figure tiles are a flex column with the value anchored to the tile bottom', () => {
    const tile = css.match(/\.op-figures button\s*{([^}]*)}/)?.[1] ?? '';
    expect(tile, '.op-figures button rule').toContain('display: flex');
    expect(tile, '.op-figures button rule').toContain('flex-direction: column');
    const value = css.match(/\.op-figures strong\s*{([^}]*)}/)?.[1] ?? '';
    expect(value, '.op-figures strong rule').toContain('margin-top: auto');
  });

  it('last figure spans the remainder at ≤1100px (3-col) and full width at ≤640px (2-col)', () => {
    const i1100 = css.indexOf('.op-figures { grid-template-columns: repeat(3');
    expect(i1100).toBeGreaterThan(-1);
    const seg1100 = css.slice(css.lastIndexOf('@media (max-width: 1100px)', i1100), css.indexOf('\n}', i1100));
    expect(seg1100).toContain('.op-figures button:last-child { grid-column: span 2; }');

    const i640 = css.indexOf('.op-figures { grid-template-columns: repeat(2');
    expect(i640).toBeGreaterThan(-1);
    const seg640 = css.slice(css.lastIndexOf('@media (max-width: 640px)', i640), css.indexOf('\n}', i640));
    expect(seg640).toContain('.op-figures button:last-child { grid-column: 1 / -1; }');
  });

  it('phone header keeps period control + See reports on one nowrap row (dashboard-scoped)', () => {
    const i640 = css.indexOf('.op-figures { grid-template-columns: repeat(2');
    const seg640 = css.slice(css.lastIndexOf('@media (max-width: 640px)', i640), css.indexOf('\n}', i640));
    expect(seg640).toContain('.op-dash-tools { flex-wrap: nowrap; width: 100%; gap: 8px; }');
    expect(seg640).toContain('.op-dash-tools .op-choice { flex: 1 1 auto; min-width: 0; }');
    expect(seg640).toContain('.op-dash-tools .op-btn { flex: none; white-space: nowrap; }');
    // The nowrap row is scoped to the Dashboard header — the shared
    // .op-head-tools wrap (tickets/assets/…) must stay untouched.
    const dashSrc = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'OpusDashboard.tsx'), 'utf8');
    expect(dashSrc).toContain('op-head-tools op-dash-tools');
    expect(seg640).not.toContain('.op-head-tools { flex-wrap: nowrap');
  });

  it('changelog page carries scoped .op-changelog-* rules (Choice-mirrored filters, wrap-anywhere titles)', () => {
    for (const cls of [
      '.op-changelog {',
      '.op-changelog-filters {',
      '.op-changelog-chip {',
      '.op-changelog-chip[aria-pressed="true"] {',
      '.op-changelog-chip:focus-visible {',
      '.op-changelog-groups {',
      '.op-changelog-date {',
      '.op-changelog-items {',
      '.op-changelog-item {',
      '.op-changelog-label {',
      '.op-changelog-kindchip {',
      '.op-changelog-pr {',
    ]) {
      expect(css, cls).toContain(`[data-family="opus"] ${cls}`);
    }
    // R12/D19: chips mirror the shared Choice button — 12px radius token,
    // transparent + ink when pressed, --op-ctl tier (no 999px/accent one-off).
    // Removing any of these must fail here.
    const chipBody = css.match(/\[data-family="opus"\] \.op-changelog-chip\s*{([^}]*)}/)?.[1] ?? '';
    expect(chipBody).toContain('min-height: var(--op-ctl)');
    expect(chipBody).toContain('border-radius: var(--op-radius)');
    expect(chipBody).toContain('background: transparent');
    expect(chipBody).not.toContain('999px');
    const pressedBody = css.match(/\[data-family="opus"\] \.op-changelog-chip\[aria-pressed="true"\]\s*{([^}]*)}/)?.[1] ?? '';
    expect(pressedBody).toContain('background: var(--op-ink)');
    expect(pressedBody).toContain('color: var(--op-bg)');
    const filtersBody = css.match(/\[data-family="opus"\] \.op-changelog-filters\s*{([^}]*)}/)?.[1] ?? '';
    expect(filtersBody).toContain('gap: 2px');
    expect(filtersBody).toContain('overflow-x: auto');
    // Long titles wrap instead of forcing horizontal overflow at 390px.
    const labelBody = css.match(/\[data-family="opus"\] \.op-changelog-label\s*{([^}]*)}/)?.[1] ?? '';
    expect(labelBody).toContain('overflow-wrap: anywhere');
    expect(labelBody).toContain('min-width: 0');
  });
});

describe('opus parity Card D residuals (R5/R11/R24)', () => {
  it('R5: People email is its own line (break-word, no anywhere split) and the caption sits under a full-width bar', () => {
    const emailBody = css.match(/\[data-family="opus"\] \.op-ppl-email\s*{([^}]*)}/)?.[1] ?? '';
    expect(emailBody).toContain('display: block');
    expect(emailBody).toContain('overflow-wrap: break-word');
    expect(emailBody).not.toContain('anywhere');
    const datelineBody = css.match(/\[data-family="opus"\] \.op-ppl-dateline\s*{([^}]*)}/)?.[1] ?? '';
    expect(datelineBody).not.toContain('anywhere');
    const rowBody = css.match(/\[data-family="opus"\] \.op-ppl-meterrow\s*{([^}]*)}/)?.[1] ?? '';
    expect(rowBody).toContain('display: grid');
    const meterBody = css.match(/\[data-family="opus"\] \.op-ppl-meterrow \.op-meter\s*{([^}]*)}/)?.[1] ?? '';
    expect(meterBody).toContain('width: 100%');
    // Markup must actually use the email class (no inline anywhere left).
    const onboardingSrc = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'OpusOnboarding.tsx'), 'utf8');
    expect(onboardingSrc).toContain('className="op-ppl-email"');
    const datelineAt = onboardingSrc.indexOf('op-ppl-dateline');
    expect(onboardingSrc.slice(datelineAt, datelineAt + 400)).not.toContain('overflowWrap');
    // N3: the email span is display:block, so a " · " separator before
    // it dangles at the end of the dateline — no separator may render.
    expect(onboardingSrc.slice(datelineAt, datelineAt + 400)).not.toContain('· <span className="op-ppl-email"');
  });

  it('R11: the lane ink rule is dropped at phone width only (desktop lanes keep border-top)', () => {
    // Base lane rule still carries the rule (641–860px board).
    const laneBody = css.match(/\[data-family="opus"\] \.op-tkt-lane\s*{([^}]*)}/)?.[1] ?? '';
    expect(laneBody).toContain('border-top: 2px solid var(--op-ink)');
    // The ≤640px block zeroes it.
    const phoneStart = css.indexOf('@media (max-width: 640px) {\n  [data-family="opus"] .op-tkt-lanepick');
    expect(phoneStart).toBeGreaterThan(-1);
    expect(css.slice(phoneStart, phoneStart + 600)).toContain('.op-tkt-lane { border-top: 0; }');
  });

  it('R24: no monospace stacks remain in opus.css; every ID class uses body font + tabular figures', () => {
    expect(css).not.toContain('ui-monospace');
    expect(css).not.toContain('SF Mono');
    for (const cls of [
      'op-rep-tag',
      'op-audit-mono',
      'op-cmdb-tag',
      'op-mst-mono',
      'op-mst-tag',
      'op-set-mono',
      'op-scan-mono-sub',
      'op-scan-maninput',
      'op-scan-targettag',
      'op-asset-tag',
    ]) {
      const body = css.match(new RegExp(`\\[data-family="opus"\\] \\.${cls}\\s*{([^}]*)}`))?.[1] ?? '';
      expect(body, cls).toContain('font-variant-numeric: tabular-nums');
      expect(body, cls).not.toContain('monospace');
    }
    // Labels print preview + table tags ride Tailwind tabular-nums, not font-mono.
    const labelsSrc = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'OpusLabels.tsx'), 'utf8');
    expect(labelsSrc).not.toContain('font-mono');
    expect(labelsSrc).toContain('tabular-nums');
  });
});

describe('opus motion bindings (C2)', () => {
  it('removes the old op-rise/op-slide enter block but keeps the reduced-motion pins (ex-754-757)', () => {
    expect(css).not.toContain('op-rise');
    expect(css).not.toContain('op-slide');
    // The pinned reduced-motion block survives untouched.
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toMatch(/\[data-family="opus"\] \.op-tab\s*{\s*transition:\s*none;\s*}/);
    expect(css).toMatch(/\[data-family="opus"\] \.op-sheet\s*{\s*transition:\s*none;\s*}/);
  });

  it('switch knob travels by translateX (no left animation) with token transitions', () => {
    const knob = css.match(/\[data-family="opus"\] \.op-set-switchknob\s*{([^}]*)}/)?.[1] ?? '';
    expect(knob).toContain('left: 2px');
    expect(knob).toContain('transition: transform var(--mo-base) var(--mo-ease-emphasized)');
    expect(css).toMatch(
      /\.op-set-switch\.on \.op-set-switchknob\s*{\s*transform:\s*translateX\(22px\);\s*}/,
    );
    expect(css).not.toContain('left: calc(100% - 20px)');
  });

  it('opus-motion.css binds press/hover, the Choice pill, the ticking checkbox and skeleton sheen to tokens', () => {
    // Press: 80ms token down to --mo-press, full mode only.
    expect(opusMotionCss).toContain('transform var(--mo-instant) var(--mo-ease-emphasized)');
    expect(opusMotionCss).toContain('transform: scale(var(--mo-press))');
    expect(opusMotionCss).toContain('html[data-motion="full"][data-family="opus"]');
    for (const sel of ['.op-btn', '.op-tab', '.op-iconbtn', '.op-choice button', '.op-sheet-tile']) {
      expect(opusMotionCss, sel).toContain(sel);
    }
    // Sliding pill: pill paints in full mode; selected button goes transparent.
    expect(opusMotionCss).toContain('.op-choice-pill');
    expect(opusMotionCss).toMatch(/\.op-choice button\[aria-pressed="true"\]\s*{\s*background:\s*transparent;/);
    // Ticking checkbox.
    expect(opusMotionCss).toContain('@keyframes op-check-pop');
    expect(opusMotionCss).toContain('.op-checkbox:checked:not(:indeterminate)::after');
    // Skeleton sheen is transform-only and capped past 12 blocks.
    expect(opusMotionCss).toContain('animation: mo-sheen');
    expect(opusMotionCss).toContain(':nth-of-type(n+13)::after');
  });
});

describe('opus.css contained defects D7/D8/D9 (prototype parity)', () => {
  it('D7: KB empty state stretches instead of sticking to the panel start edge', () => {
    expect(css).toMatch(/\[data-family="opus"\] \.op-kb-panel > \.op-empty\s*{\s*justify-self:\s*stretch;\s*}/);
  });

  it('D8: QR Labels status badges keep the inline-flex pill width (no flex stretch rule)', () => {
    expect(css).not.toContain('.op-lab-tbl td .op-badge');
    expect(css).toMatch(/\.op-badge\s*{[^}]*display:\s*inline-flex;/);
  });

  it('D9: Scan camera-off message is in-flow with a min height and >=16px inset padding', () => {
    expect(css).toMatch(/\.op-scan-cam:has\(\.op-scan-off\)\s*{\s*aspect-ratio:\s*auto;\s*background:\s*var\(--op-surface\);\s*}/);
    const off = css.match(/\.op-scan-off\s*{([^}]*)}/)?.[1] ?? '';
    expect(off).toContain('min-height: 280px;');
    expect(off).toContain('position: relative;');
    expect(off).not.toContain('position: absolute;');
    expect(off).toContain('max(16px,');
  });
});

describe('opus.css page composition D5/D10/D11 (prototype parity)', () => {
  const onboardingSrc = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), 'OpusOnboarding.tsx'),
    'utf8',
  );

  it('D5: People moves form a 320px auto-fill card wall of borderless tint cards', () => {
    const moves = css.match(/\[data-family="opus"\] \.op-ppl-moves\s*{([^}]*)}/)?.[1] ?? '';
    expect(moves).toContain('grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr));');
    const move = css.match(/\[data-family="opus"\] \.op-ppl-move\s*{([^}]*)}/)?.[1] ?? '';
    expect(move).toContain('background: var(--op-tint);');
    expect(move).toContain('padding: 22px;');
    expect(move).toContain('--op-track: var(--op-surface);');
    expect(move).not.toMatch(/border:\s*1px/);
  });

  it('D5: the untickable page subtitle is cut (checklist stays in the drawer)', () => {
    expect(onboardingSrc).not.toContain('Ticking a device or access step');
    expect(onboardingSrc).not.toContain('Joiner checklist — assign assets');
    expect(onboardingSrc).not.toContain('Leaver checklist — recover assets');
  });

  it('D10: Licenses hero figure uses the prototype clamp and seats form a 300px auto-fill grid', () => {
    const fig = css.match(/\[data-family="opus"\] \.op-lic-hero-fig\s*{([^}]*)}/)?.[1] ?? '';
    expect(fig).toContain('font-size: clamp(48px, 8vw, 104px);');
    const rows = css.match(/\[data-family="opus"\] \.op-lic-rows\s*{([^}]*)}/)?.[1] ?? '';
    expect(rows).toContain('display: grid;');
    expect(rows).toContain('grid-template-columns: repeat(auto-fill, minmax(min(300px, 100%), 1fr));');
    expect(rows).toContain('gap: 36px 40px;');
    const row = css.match(/\[data-family="opus"\] \.op-lic-row\s*{([^}]*)}/)?.[1] ?? '';
    expect(row).toContain('flex-direction: column;');
    expect(row).toContain('align-items: flex-start;');
    expect(row).not.toContain('border-bottom: 1px');
    const main = css.match(/\[data-family="opus"\] \.op-lic-main\s*{([^}]*)}/)?.[1] ?? '';
    expect(main).toContain('flex: none;');
    expect(main).toContain('width: 100%;');
    expect(main).not.toContain('1 1 280px');
  });

  it('D11: ticket cards are borderless-tint 16px cards, peach on hover, avatar on surface', () => {
    const card = css.match(/\[data-family="opus"\] \.op-tkt-card\s*{([^}]*)}/)?.[1] ?? '';
    expect(card).toContain('background: var(--op-tint);');
    expect(card).toContain('border-radius: 16px;');
    expect(card).toContain('border: 1px solid transparent;');
    expect(card).not.toContain('border: 1px solid var(--op-line)');
    expect(css).toMatch(/\[data-family="opus"\] \.op-tkt-card:hover\s*{\s*background:\s*var\(--op-field\);\s*}/);
    expect(css).toMatch(/\[data-family="opus"\] \.op-tkt-card \.op-face\s*{\s*background:\s*var\(--op-surface\);\s*}/);
    // R1: the unfilled neutral tone now carries zero inline padding, so
    // the first-badge -10px compensation margin is gone (it existed only
    // to cancel the old pill padding); filled pills keep their padding.
    expect(css).not.toMatch(/\.op-tkt-card-tags > \.op-badge\.neutral:first-child/);
  });

  it('D11: above 860px board lanes are a fixed 4-column grid with no top rule or inner scroll', () => {
    // Anchor to the lanes block itself: the sheet now has several
    // min-width:861px blocks, so the first one is not necessarily this one.
    const lanesAt = css.indexOf('grid-template-columns: repeat(4, minmax(0, 1fr))');
    const wide = css.slice(css.lastIndexOf('@media (min-width: 861px)', lanesAt));
    expect(wide).toContain('[data-family="opus"] .op-tkt-lanes');
    expect(wide).toContain('grid-template-columns: repeat(4, minmax(0, 1fr));');
    const lane = wide.match(/\[data-family="opus"\] \.op-tkt-lane\s*{([^}]*)}/)?.[1] ?? '';
    expect(lane).toContain('min-width: 0;');
    expect(lane).toContain('max-width: none;');
    expect(lane).toContain('border-top: 0;');
    expect(lane).toContain('padding-top: 0;');
    const ul = wide.match(/\[data-family="opus"\] \.op-tkt-lane ul\s*{([^}]*)}/)?.[1] ?? '';
    expect(ul).toContain('max-height: none;');
    expect(ul).toContain('overflow-y: visible;');
  });
});

describe('opus.css parity residuals Card B R15/R13/R18 (post-opus verify)', () => {
  it('R15: ticket title cell has no width cap or ellipsis; ID+requester sub-line exists', () => {
    const title = css.match(/\[data-family="opus"\] \.op-tkt-titlecell\s*{([^}]*)}/)?.[1] ?? '';
    expect(title).toContain('overflow-wrap: anywhere;');
    expect(title).not.toContain('max-width: 260px');
    expect(title).not.toContain('text-overflow: ellipsis');
    expect(title).not.toContain('white-space: nowrap');
    const sub = css.match(/\[data-family="opus"\] \.op-tkt-title-sub\s*{([^}]*)}/)?.[1] ?? '';
    expect(sub).toContain('display: block;');
    expect(sub).toContain('color: var(--op-soft);');
    // Assignee names stay on one line now the title column takes the slack.
    expect(css).toMatch(/\[data-family="opus"\] \.op-tkt-table \.op-who\s*{\s*white-space:\s*nowrap;\s*}/);
  });

  it('R13: settings head rows never wrap; text shrinks beside a fixed control', () => {
    const headrow = css.match(/\[data-family="opus"\] \.op-set-headrow\s*{([^}]*)}/)?.[1] ?? '';
    expect(headrow).toContain('display: flex;');
    expect(headrow).not.toContain('flex-wrap: wrap');
    const headtext = css.match(/\[data-family="opus"\] \.op-set-headtext\s*{([^}]*)}/)?.[1] ?? '';
    expect(headtext).toContain('flex: 1;');
    expect(headtext).toContain('min-width: 0;');
    const ssotitle = css.match(/\[data-family="opus"\] \.op-set-ssotitle\s*{([^}]*)}/)?.[1] ?? '';
    expect(ssotitle).toContain('flex: 1;');
    expect(ssotitle).toContain('min-width: 0;');
    const btn = css.match(/\[data-family="opus"\] \.op-set-headrow > \.op-btn\s*{([^}]*)}/)?.[1] ?? '';
    expect(btn).toContain('flex: none;');
  });

  it('R18: device rows start flush, category icons are ink, person count aligns under the name', () => {
    const row = css.match(/\[data-family="opus"\] \.op-asset-row\s*{([^}]*)}/)?.[1] ?? '';
    expect(row).toContain('padding-inline-start: 0;');
    const icon = css.match(/\[data-family="opus"\] \.op-asset-cat-icon\s*{([^}]*)}/)?.[1] ?? '';
    expect(icon).toContain('color: var(--op-ink);');
    expect(icon).not.toContain('var(--op-soft)');
    expect(css).toMatch(
      /\[data-family="opus"\] \.op-holder > h2:has\(> \.op-who\) small\s*{[^}]*flex-basis:\s*100%;[^}]*margin-inline-start:\s*32px;/s,
    );
    const sheet = css.match(/\[data-family="opus"\] \.op-asset-filter-sheet\s*{([^}]*)}/)?.[1] ?? '';
    expect(sheet).toContain('display: grid;');
  });
});

describe('opus.css Today full-height panel (prototype-literal hero)', () => {
  it('desktop-only (>860px) .op-today min-height fills the viewport below the top bar (no 212px reservation)', () => {
    expect(css).toMatch(
      /@media \(min-width: 861px\)\s*{\s*\[data-family="opus"\] \.op-today\s*{\s*min-height:\s*calc\(100dvh - \(var\(--op-ctl\) \+ 21px \+ env\(safe-area-inset-top, 0px\)\)\);\s*}\s*}/,
    );
    // The old Coming-up reservation is gone from the whole sheet.
    expect(css).not.toContain('212px');
    // Exactly one .op-today min-height in the sheet, and it is the desktop one.
    expect(css.match(/\.op-today\s*{[^}]*min-height/g) ?? []).toHaveLength(1);
    // The base rule carries no min-height (content-driven below the gate).
    const base = css.match(/\[data-family="opus"\] \.op-today\s*{([^}]*)}/)?.[1] ?? '';
    expect(base).not.toContain('min-height');
  });

  it('phone (≤640px) block keeps the single-column layout with no .op-today min-height', () => {
    const start = css.indexOf('@media (max-width: 640px)');
    const end = css.indexOf('@media (max-width: 860px)', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const phone = css.slice(start, end);
    expect(phone).toContain('[data-family="opus"] .op-main.flush');
    expect(phone.match(/\.op-today[^}]*min-height/)?.[0] ?? '').toBe('');
    expect(phone).not.toContain('calc(100dvh');
  });
});

describe('opus.css parity Card C polish (R6/R8/R10/R25/R27)', () => {
  it('R6: Licenses peach-panel text uses ink, not the soft tone', () => {
    expect(ruleBody('op-lic-savingsband')).toContain('color: var(--op-ink)');
    expect(ruleBody('op-lic-savingsband')).not.toContain('var(--op-soft)');
    expect(css).toMatch(/\.op-lic-hero \.op-quiet\s*{[^}]*color:\s*var\(--op-ink\)/s);
    expect(css).toMatch(/\.op-lic-hero-fig small\s*{[^}]*color:\s*var\(--op-ink\)/s);
    // Ink clears AA on the peach field in both schemes.
    expect(contrastRatio('#33162f', '#ffcdbd')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#f8eaf0', '#4a2440')).toBeGreaterThanOrEqual(4.5);
  });

  it('R8: Reports nav labels pull 14px back to their headings; headings are semibold', () => {
    const btn = css.match(/\.op-reports-nav button\s*{([^}]*)}/)?.[1] ?? '';
    expect(btn).toContain('margin-inline-start: -14px');
    const h2 = css.match(/\.op-reports-nav h2\s*{([^}]*)}/)?.[1] ?? '';
    expect(h2).toContain('font-weight: 600');
  });

  it('R10: KB panel uses the standard card border and large radius', () => {
    const panel = ruleBody('op-kb-panel');
    expect(panel).toContain('border: 1px solid var(--op-line)');
    expect(panel).toContain('border-radius: var(--op-radius-lg)');
    expect(panel).not.toContain('var(--op-line-strong)');
  });

  it('R25: sortable header buttons carry zero inline padding', () => {
    for (const cls of ['op-tkt-sortbtn', 'op-mst-sortbtn']) {
      const body = ruleBody(cls);
      expect(body, cls).toContain('padding: 4px 0');
      expect(body, cls).not.toContain('4px 2px');
    }
  });

  it('R27: one placeholder colour rule covers every opus input and textarea', () => {
    expect(css).toMatch(/\[data-family="opus"\] input::placeholder,\s*\[data-family="opus"\] textarea::placeholder\s*{[^}]*color:\s*var\(--op-soft\); opacity:\s*1/s);
    expect(css).toMatch(/\.master-search-icon\s*{[^}]*color:\s*var\(--op-soft\)/s);
  });
});

describe('opus.css D12 group layout (prototype .group + .decide)', () => {
  const appsSrc = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), 'OpusApps.tsx'),
    'utf8',
  );

  it('warranty groups are a label+rows grid under a strong hairline, pager in the rows column', () => {
    const group = ruleBody('op-warr-group');
    expect(group).toContain('display: grid;');
    expect(group).toContain('grid-template-columns: minmax(180px, 1fr) 4fr;');
    expect(group).toContain('gap: 12px 40px;');
    expect(group).toContain('padding: 28px 0;');
    expect(group).toContain('border-top: 1px solid var(--op-line-strong);');
    expect(css).toMatch(/\.op-warr-group > \.op-pager\s*{[^}]*grid-column:\s*2;/s);
    expect(ruleBody('op-warr-rows')).toContain('min-width: 0;');
  });

  it('apps undecided rows are the prototype 3-column grid (purpose / risk / actions)', () => {
    const row = ruleBody('op-apps-row');
    expect(row).toContain('display: grid;');
    expect(row).toContain('grid-template-columns: minmax(0, 2fr) minmax(0, 1.3fr) 290px;');
    expect(row).not.toContain('display: flex');
    // The risk line is its own middle-column grid item, sibling of the
    // actions — inside .op-apps-main it could never leave the first column.
    expect(appsSrc).toMatch(/op-apps-purpose[\s\S]*?<\/div>\s*<p className="op-apps-riskline">/);
    // Phone actions keep the 44px control tier (flex stretch of .op-btn).
    expect(css).toMatch(/\.op-apps-actions \.op-btn\s*{[^}]*flex:\s*1 1 0/s);
    expect(ruleBody('op-btn')).toContain('min-height: var(--op-ctl)');
  });

  it('apps Decided group reuses the same label+rows grid as warranty', () => {
    const group = ruleBody('op-apps-group');
    expect(group).toContain('display: grid;');
    expect(group).toContain('grid-template-columns: minmax(180px, 1fr) 4fr;');
    expect(group).toContain('border-top: 1px solid var(--op-line-strong);');
    const h2 = css.match(/\[data-family="opus"\] \.op-apps-group h2\s*{([^}]*)}/)?.[1] ?? '';
    expect(h2).toContain('margin: 0;');
  });

  it('all three grids stack to one column at ≤860px (prototype breakpoint)', () => {
    const block = css.slice(css.indexOf('@media (max-width: 860px)', css.indexOf('.op-warr-group')));
    expect(block).toContain('.op-warr-group { grid-template-columns: minmax(0, 1fr); }');
    expect(block).toContain('.op-warr-group > .op-pager { grid-column: 1; }');
    expect(block).toContain('.op-apps-row { grid-template-columns: minmax(0, 1fr); }');
    expect(block).toContain('.op-apps-group { grid-template-columns: minmax(0, 1fr); }');
  });
});

describe('final review fixes 1 (D20/N2)', () => {
  it('D20: What\'s-new sheet uses only defined tokens (no --op-muted / --op-ink-2)', () => {
    expect(css).not.toContain('--op-muted');
    expect(css).not.toContain('--op-ink-2');
    // The replacement token is really defined in the token block(s).
    expect(css).toMatch(/--op-soft:\s*#[0-9a-fA-F]{3,8}/);
    for (const sel of ['.op-wn-build', '.op-wn-empty', '.op-wn-date', '.op-wn-pr']) {
      const body = css.match(new RegExp(`\\[data-family="opus"\\] \\${sel}\\s*{([^}]*)}`))?.[1] ?? '';
      expect(body, sel).toContain('color: var(--op-soft)');
    }
    // Items keep full ink — the date/build text reads quieter than them.
    const itemBody = css.match(/\[data-family="opus"\] \.op-wn-item\s*{([^}]*)}/)?.[1] ?? '';
    expect(itemBody).toContain('color: var(--op-ink)');
  });

  it('N2: phone tab count pill is smaller than the desktop nav pill', () => {
    const tabBody = css.match(/\[data-family="opus"\] \.op-tabbar \.op-count\s*{([^}]*)}/)?.[1] ?? '';
    expect(tabBody).toContain('font-size: 10px');
    expect(tabBody).toContain('padding: 1px 5px');
    // Desktop pill size is unchanged.
    const baseBody = css.match(/\[data-family="opus"\] \.op-count\s*{([^}]*)}/)?.[1] ?? '';
    expect(baseBody).toContain('font-size: 13px');
    expect(baseBody).toContain('padding: 1px 7px');
  });
});

describe('final review fixes 2 (N4/N5/N7/N8)', () => {
  it('N4: warranty/licenses/apps rows carry zero inline padding (flush with hairlines)', () => {
    expect(ruleBody('op-warr-row')).toContain('padding: 12px 0;');
    expect(ruleBody('op-lic-row')).toContain('padding: 16px 0;');
    expect(ruleBody('op-apps-row')).toContain('padding: 16px 0;');
    expect(ruleBody('op-apps-decidedrow')).toContain('padding: 12px 0;');
    for (const cls of ['op-warr-row', 'op-lic-row', 'op-apps-row', 'op-apps-decidedrow']) {
      expect(ruleBody(cls), cls).not.toMatch(/padding:\s*\d+px 8px/);
    }
  });

  it('N4: undecided apps rows rule above (border-top), not below', () => {
    const row = ruleBody('op-apps-row');
    expect(row).toContain('border-top: 1px solid var(--op-line);');
    expect(row).not.toContain('border-bottom');
  });

  it('N5: warranty rows are the prototype grid — name / dates / badge / button tracks', () => {
    const row = ruleBody('op-warr-row');
    expect(row).toContain('display: grid;');
    expect(row).toContain('grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) auto auto;');
    expect(row).not.toContain('display: flex');
    const b = css.match(/\.op-warr-main b\s*{([^}]*)}/)?.[1] ?? '';
    expect(b).toContain('overflow-wrap: anywhere;');
    expect(b).not.toContain('ellipsis');
    expect(b).not.toContain('nowrap');
    const idx = css.indexOf('@media (max-width: 560px)', css.indexOf('.op-warr-row'));
    expect(idx).toBeGreaterThan(-1);
    expect(css.slice(idx, idx + 220)).toContain('.op-warr-row { grid-template-columns: minmax(0, 1fr);');
  });

  it('N7: warranty and apps group headings are 19px / 600 like the prototype', () => {
    const warr = css.match(/\.op-warr-group-head h2\s*{([^}]*)}/)?.[1] ?? '';
    expect(warr).toContain('font-size: 19px;');
    expect(warr).toContain('font-weight: 600;');
    expect(warr).not.toContain('22px');
    const apps = css.match(/\.op-apps-group h2\s*{([^}]*)}/)?.[1] ?? '';
    expect(apps).toContain('font-size: 19px;');
    expect(apps).toContain('font-weight: 600;');
    expect(apps).not.toContain('20px');
  });

  it('N8: KB panel carries the card surface fill in both themes', () => {
    const panel = ruleBody('op-kb-panel');
    expect(panel).toContain('background: var(--op-surface);');
    expect(panel).toContain('border: 1px solid var(--op-line)');
    expect(panel).toContain('border-radius: var(--op-radius-lg)');
  });
});
