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

  it('indicator is hidden unless full mode (never an opaque blank pill)', () => {
    expect(css).toMatch(/html:not\(\[data-motion="full"\]\) \.mo-indicator\s*\{[^}]*display:\s*none/);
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
