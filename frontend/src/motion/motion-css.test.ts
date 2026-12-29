import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DUR, EASE, FADE_FLOOR, STAGGER, staggerDelayMs, staggerIndex } from './tokens';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, 'motion.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const indexCss = readFileSync(resolve(here, '../index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const rootBlock = css.match(/:root\s*\{([^}]*)\}/)?.[1] ?? '';
const varValue = (name: string) => rootBlock.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1]?.trim() ?? '';

describe('motion token parity (CSS <-> TS)', () => {
  it('durations match', () => {
    expect(varValue('--mo-instant')).toBe(`calc(${DUR.instant}ms * var(--mo-tempo))`);
    expect(varValue('--mo-fast')).toBe(`calc(${DUR.fast}ms * var(--mo-tempo))`);
    expect(varValue('--mo-base')).toBe(`calc(${DUR.base}ms * var(--mo-tempo))`);
    expect(varValue('--mo-slow')).toBe(`calc(${DUR.slow}ms * var(--mo-tempo))`);
    expect(varValue('--mo-data')).toBe(`calc(${DUR.data}ms * var(--mo-tempo))`);
    expect(varValue('--mo-celebrate')).toBe(`${DUR.celebrate}ms`);
  });

  it('easings match', () => {
    const nums = (s: string) => s.match(/[\d.]+/g)?.map(Number) ?? [];
    expect(nums(varValue('--mo-ease-standard'))).toEqual(EASE.standard);
    expect(nums(varValue('--mo-ease-enter'))).toEqual(EASE.enter);
    expect(nums(varValue('--mo-ease-exit'))).toEqual(EASE.exit);
    expect(nums(varValue('--mo-ease-emphasized'))).toEqual(EASE.emphasized);
  });

  it('stagger / travel / press / pop / fade-floor match', () => {
    expect(varValue('--mo-stagger')).toBe(`${STAGGER.step}ms`);
    expect(varValue('--mo-stagger-max')).toBe(String(STAGGER.max));
    expect(Number(varValue('--mo-fade-floor'))).toBe(FADE_FLOOR);
    expect(varValue('--mo-press')).toBe('.97');
    expect(varValue('--mo-pop')).toBe('.94');
    expect(varValue('--mo-rise')).toContain('14px');
    expect(varValue('--mo-rise-sm')).toContain('6px');
    expect(varValue('--mo-rise-lg')).toContain('28px');
  });

  it('family tempo overrides exist', () => {
    expect(css).toContain('[data-family="calm"]');
    expect(css).toContain('--mo-tempo: .85');
    expect(css).toContain('[data-family="console"]');
    expect(css).toContain('--mo-tempo: .6');
    expect(css).toContain('[data-family="neu"]');
    expect(css).toContain('--mo-tempo: 1.15');
  });

  it('stagger helpers cap delay and index', () => {
    expect(staggerDelayMs(0)).toBe(0);
    expect(staggerDelayMs(3)).toBe(105);
    expect(staggerDelayMs(20)).toBe(0); // past animated-items cap: no animation
    expect(staggerIndex(20)).toBe(STAGGER.max);
    expect(staggerIndex(-1)).toBe(0);
  });
});

describe('motion.css visibility-safety pins', () => {
  // Scrims, ripples, particles and the skeleton sheen may start at 0/optical.
  const FLOOR_EXEMPT = new Set(['mo-scrim-in', 'mo-particle', 'mo-ripple', 'mo-sheen', 'mo-draw', 'mo-ring-in', 'mo-grow-x', 'mo-grow-y', 'mo-navbar-in']);

  it('every content entrance keyframe starts at or above the fade floor', () => {
    const starts = [...css.matchAll(/@keyframes\s+(mo-[\w-]+)\s*\{/g)];
    expect(starts.length).toBeGreaterThan(10);
    starts.forEach((m, i) => {
      const name = m[1];
      if (FLOOR_EXEMPT.has(name)) return;
      const from = m.index ?? 0;
      const to = starts[i + 1]?.index ?? css.length;
      const body = css.slice(from, to);
      const firstOpacity = body.match(/(?:from|0%)\s*\{[^}]*opacity:\s*(var\(--mo-fade-floor\)|[\d.]+)/)?.[1];
      if (firstOpacity === undefined || firstOpacity.startsWith('var(')) return;
      expect(Number(firstOpacity), name).toBeGreaterThanOrEqual(FADE_FLOOR);
    });
  });

  it('no content entrance uses forwards/both fill', () => {
    const animationDecls = [...css.matchAll(/animation:\s*([^;]+);/g)].map((m) => m[1]);
    expect(animationDecls.length).toBeGreaterThan(10);
    for (const decl of animationDecls) {
      expect(decl).not.toMatch(/\b(forwards|both)\b/);
    }
  });

  it('entrance styles apply only under html[data-motion="full"]', () => {
    for (const sel of ['.mo-reveal', '.mo-stagger-item', '.mo-modal', '.mo-drawer', '.mo-sheet', '.mo-menu', '.mo-page-reveal', '.mo-empty-reveal']) {
      const idx = css.indexOf(sel);
      expect(idx, sel).toBeGreaterThan(-1);
      const chunkStart = css.lastIndexOf('}', idx) + 1;
      const chunk = css.slice(chunkStart, idx);
      expect(chunk, sel).toContain('html[data-motion="full"]');
    }
    // No unscoped entrance animation on the base classes.
    expect(css).not.toMatch(/(^|\n)\.mo-reveal\s*\{[^}]*animation:/);
    expect(css).not.toMatch(/(^|\n)\.mo-modal\s*\{[^}]*animation:/);
  });

  it('no transform/filter/will-change on .mo-page', () => {
    const pageRules = [...css.matchAll(/([^{}]*\.mo-page[^{}]*)\{([^}]*)\}/g)];
    expect(pageRules.length).toBeGreaterThan(0);
    for (const [, , body] of pageRules) {
      expect(body).not.toMatch(/transform|filter|will-change/);
    }
  });

  it('exit ghosts suppress descendant entrances (root WAAPI exit untouched)', () => {
    expect(css).toMatch(/\.mo-ghost \*\s*\{[^}]*animation:\s*none !important/);
    expect(css).toMatch(/\.mo-ghost \*\s*\{[^}]*transition:\s*none !important/);
    // Not on the root itself: the root carries the WAAPI exit animation.
    expect(css).not.toMatch(/\.mo-ghost\s*\{[^}]*animation:\s*none/);
  });

  it('print reset forces unrevealed Reveal content fully visible (F2)', () => {
    const printBlock = css.match(/@media print\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(printBlock, 'motion.css needs an @media print block').not.toBe('');
    expect(printBlock).toContain('.mo-reveal:not(.mo-revealed)');
    expect(printBlock).toContain('[data-mo-reveal]:not(.mo-revealed)');
    expect(printBlock).toMatch(/opacity:\s*1/);
    expect(printBlock).toMatch(/transform:\s*none/);
    expect(printBlock).toMatch(/animation:\s*none/);
    // The reset must not be weaker than the pending rule it overrides:
    // both selectors carry html[data-motion="full"] + :not(.mo-revealed),
    // so the print rule wins on specificity/order in print medium.
    expect(printBlock).toContain('html[data-motion="full"] .mo-reveal:not(.mo-revealed)');
  });

  it('indicator is hidden unless full mode (never an opaque blank pill)', () => {
    expect(css).toMatch(/html:not\(\[data-motion="full"\]\) \.mo-indicator\s*\{[^}]*display:\s*none/);
  });
});

describe('shell-motion sliding-pill cascade (portal full-mode pin)', () => {
  const shellCss = readFileSync(resolve(here, 'shell-motion.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const opusCss = readFileSync(resolve(here, '../opus/opus.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  /** Full rule text (selector list + block) containing `needle`. */
  const ruleContaining = (source: string, needle: string): string => {
    const idx = source.indexOf(needle);
    expect(idx, needle).toBeGreaterThan(-1);
    const start = source.lastIndexOf('}', idx) + 1;
    const end = source.indexOf('}', idx) + 1;
    return source.slice(start, end).trim();
  };
  /** Class-level specificity (our selectors: attributes + classes only, no ids/elements). */
  const classLevel = (selector: string): number => {
    const noAttrs = selector.replace(/\[[^\]]+\]/g, ' § ');
    const attrs = selector.match(/\[[^\]]+\]/g)?.length ?? 0;
    return attrs + (noAttrs.match(/\.[A-Za-z_][\w-]*/g)?.length ?? 0);
  };
  const selectorsOf = (rule: string): string[] =>
    rule.slice(0, rule.indexOf('{')).split(',').map((s) => s.trim()).filter(Boolean);

  const transparentPortalSel = '[data-family="opus"] .op-portal .op-p-bar .op-nav.mo-ind-on .op-navlink.on';
  const transparentRule = ruleContaining(shellCss, '.op-portal .op-p-bar .op-nav.mo-ind-on .op-navlink.on');
  const opusPortalOn = ruleContaining(opusCss, '.op-portal .op-p-bar .op-navlink.on');
  const opusWorkspaceOn = ruleContaining(opusCss, '[data-family="opus"] .op-navlink.on');

  it('portal transparent selector outranks the competing opus.css .on rules on specificity (not order)', () => {
    expect(opusPortalOn).toContain('background: var(--op-ink)');
    expect(opusWorkspaceOn).toContain('background: var(--op-tint)');
    expect(transparentRule).toMatch(/background:\s*transparent/);
    const portalSel = selectorsOf(transparentRule).find((s) => s === transparentPortalSel);
    const workspaceSel = selectorsOf(transparentRule).find((s) => s.includes('.op-nav.mo-ind-on .op-navlink.on'));
    expect(portalSel, 'portal-scoped transparent selector').toBeTruthy();
    expect(workspaceSel, 'workspace transparent selector').toBeTruthy();
    // Competing portal .on is (0,5,0): the old workspace-only selector tied
    // it and lost on cascade order (opus.css imports after motion.css).
    expect(classLevel(portalSel!)).toBeGreaterThan(classLevel(selectorsOf(opusPortalOn)[0]));
    expect(classLevel(workspaceSel!)).toBeGreaterThan(classLevel(selectorsOf(opusWorkspaceOn)[0]));
  });

  // Real cascade in jsdom: shell-motion rules injected FIRST (built order:
  // motion.css before opus.css), then the competing opus.css .on rules.
  // The portal pill only shows because specificity beats order here.
  const THEMES = [
    { name: 'light', ink: '#0d3a2b', tint: '#e6f6ed', bg: '#ffffff', inkRgb: 'rgb(13, 58, 43)', tintRgb: 'rgb(230, 246, 237)', bgRgb: 'rgb(255, 255, 255)' },
    { name: 'dark', ink: '#e6f7ee', tint: '#1c3d31', bg: '#0c1f18', inkRgb: 'rgb(230, 247, 238)', tintRgb: 'rgb(28, 61, 49)', bgRgb: 'rgb(12, 31, 24)' },
  ] as const;

  const mount = (t: (typeof THEMES)[number], motion: 'full' | 'reduced') => {
    const on = motion === 'full' ? ' mo-ind-on' : '';
    const style = document.createElement('style');
    style.textContent = [
      transparentRule,
      ruleContaining(shellCss, '.op-nav .op-navlink'),
      ruleContaining(shellCss, '[data-family="opus"] .op-nav-indicator'),
      opusPortalOn,
      opusWorkspaceOn,
      ruleContaining(css, '.mo-indicator'),
      ruleContaining(css, 'html:not([data-motion="full"]) .mo-indicator'),
    ].join('\n');
    document.head.appendChild(style);
    document.documentElement.setAttribute('data-family', 'opus');
    document.documentElement.setAttribute('data-motion', motion);
    const root = document.createElement('div');
    root.setAttribute('style', `--op-ink: ${t.ink}; --op-tint: ${t.tint}; --op-bg: ${t.bg};`);
    root.innerHTML =
      `<div class="op-portal"><header class="op-p-bar"><nav class="op-nav${on}">` +
      `<span class="mo-indicator op-nav-indicator"></span><a class="op-navlink on">Portal</a></nav></header></div>` +
      `<nav class="op-nav${on}"><span class="mo-indicator op-nav-indicator"></span><a class="op-navlink on">Work</a></nav>`;
    document.body.appendChild(root);
    const cleanup = () => {
      style.remove();
      root.remove();
      document.documentElement.removeAttribute('data-family');
      document.documentElement.removeAttribute('data-motion');
    };
    const links = [...root.querySelectorAll('a.op-navlink')] as HTMLElement[];
    const pills = [...root.querySelectorAll('.op-nav-indicator')] as HTMLElement[];
    return { links, pills, cleanup };
  };

  it.each(THEMES)('full mode ($name): workspace + portal active links compute transparent, pill visible behind label', (t) => {
    const { links, pills, cleanup } = mount(t, 'full');
    try {
      const [portal, workspace] = links;
      expect(getComputedStyle(portal).backgroundColor, 'portal').toBe('rgba(0, 0, 0, 0)');
      expect(getComputedStyle(workspace).backgroundColor, 'workspace').toBe('rgba(0, 0, 0, 0)');
      // Portal label keeps its .on colour (--op-bg reading on the ink pill).
      expect(getComputedStyle(portal).color).toBe(t.bgRgb);
      for (const link of links) {
        const cs = getComputedStyle(link);
        expect(cs.position).toBe('relative');
        expect(cs.zIndex).toBe('1');
      }
      for (const pill of pills) {
        expect(getComputedStyle(pill).display, 'pill').not.toBe('none');
        expect(getComputedStyle(pill).zIndex).toBe('0');
      }
    } finally {
      cleanup();
    }
  });

  it.each(THEMES)('reduced mode ($name): no mo-ind-on, opaque .on fallback kept, pill display:none', (t) => {
    const { links, pills, cleanup } = mount(t, 'reduced');
    try {
      const [portal, workspace] = links;
      expect(getComputedStyle(portal).backgroundColor, 'portal').toBe(t.inkRgb);
      expect(getComputedStyle(workspace).backgroundColor, 'workspace').toBe(t.tintRgb);
      for (const pill of pills) expect(getComputedStyle(pill).display).toBe('none');
    } finally {
      cleanup();
    }
  });
});

describe('index.css reduced-motion kill switch', () => {
  const block = indexCss.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/)?.[1] ?? '';

  it('zeroes both animation-delay and transition-delay', () => {
    expect(block).toContain('animation-delay: 0ms !important');
    expect(block).toContain('transition-delay: 0ms !important');
    expect(block).toContain('animation-duration: 0.01ms !important');
    expect(block).toContain('transition-duration: 0.01ms !important');
  });

  it('exempts [data-mo-essential] so loaders keep moving', () => {
    const essential = block.match(/\[data-mo-essential\][^{]*\{([^}]*)\}/)?.[1] ?? '';
    expect(essential).toContain('animation-iteration-count: infinite');
    expect(essential).toContain('animation-duration: 1.6s');
  });
});
