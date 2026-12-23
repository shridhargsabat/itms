import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * P4-A refined-glass pin: the dir-b discipline block in index.css must
 * (a) stay guard-chain scoped so calm/console/non-liquid themes render
 * unchanged, (b) keep solid-ink text at >= 4.5:1 over the worst-case
 * glass composite, and (c) keep the slide-over drawers solid.
 */
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../index.css'), 'utf8');
const block = css.slice(css.indexOf('P4-A: refined glass'));

const LIGHT_GUARD =
  ':root:not(.dark):not(.theme-paper):not(.theme-console):not(.theme-bold):not(.theme-shell):not(.theme-terminal):not(.theme-clarity):not(.theme-clarity-dark):not(.ledgerly-dark):not(.ledgerly-light)';
const DARK_GUARD =
  '.dark:not(.theme-console):not(.theme-bold):not(.theme-terminal):not(.theme-clarity):not(.theme-clarity-dark):not(.ledgerly-dark)';

function token(name: string, occurrence = 0): string {
  const matches = [...block.matchAll(new RegExp(`${name}:\\s*(#[0-9A-Fa-f]{6})`, 'g'))];
  const m = matches[occurrence];
  if (!m) throw new Error(`token ${name} occurrence ${occurrence} missing`);
  return m[1];
}

function hexToRgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance([r, g, b]: [number, number, number]): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(fg: [number, number, number], bg: [number, number, number]): number {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

function compositeOver(fg: [number, number, number], alpha: number, bg: [number, number, number]): [number, number, number] {
  return fg.map((f, i) => alpha * f + (1 - alpha) * bg[i]) as [number, number, number];
}

describe('P4-A refined glass scope', () => {
  it('keeps a non-empty block', () => {
    expect(block.length).toBeGreaterThan(1000);
  });

  it('scopes every refined rule under the light or dark guard chain (R9)', () => {
    expect(block).not.toMatch(/(?<!\()\.(theme|ledgerly)-[a-z-]+/);
    expect(block).toContain(`${LIGHT_GUARD} .glass-refined .glass-card`);
    expect(block).toContain(`${DARK_GUARD} .glass-refined .glass-card`);
    expect(block).toContain(`${LIGHT_GUARD} .glass-refined-shell aside.glass-chrome`);
    expect(block).toContain(`${DARK_GUARD} .modal-panel.animate-slide-in-right`);
  });

  it('uses one blur material, 20px panels and a solid drawer panel', () => {
    expect(block).toContain('blur(18px) saturate(1.25)');
    expect(block).toContain('border-radius: 20px');
    expect(block).toContain('background: var(--glass-refined-solid)');
    expect(block).toContain('backdrop-filter: none');
  });

  it('aligns every dark chain to the verbatim form (with :not(.theme-clarity))', () => {
    expect(block).not.toContain(
      '.dark:not(.theme-console):not(.theme-bold):not(.theme-terminal):not(.theme-clarity-dark):not(.ledgerly-dark)',
    );
    expect(block).toContain(DARK_GUARD);
  });

  it('mirrors the reduced-transparency guard after the P4-A block for every background/shadow selector', () => {
    const reduceStart = block.lastIndexOf('@media (prefers-reduced-transparency: reduce)');
    expect(reduceStart).toBeGreaterThan(-1);
    // The mirror must sit after the P4-A rules it overrides.
    expect(reduceStart).toBeGreaterThan(block.indexOf(':focus-visible'));
    const mirror = block.slice(reduceStart);
    const suffixes = [
      '.glass-refined-shell aside.glass-chrome',
      '.glass-refined-shell header.glass-chrome',
      '.glass-refined-shell aside nav a[aria-current="page"]',
      '.glass-refined .glass-card',
      '.glass-refined .glass-chrome',
      '.glass-refined .liquid-glass-panel',
      '.glass-refined .liquid-glass-subcard',
      '.modal-panel.animate-slide-in-right',
    ];
    for (const suffix of suffixes) {
      expect(mirror, suffix).toContain(`${LIGHT_GUARD} ${suffix}`);
      expect(mirror, suffix).toContain(`${DARK_GUARD} ${suffix}`);
    }
    expect(mirror).toContain('backdrop-filter: none !important');
    expect(mirror).toContain('background: var(--t-surface); box-shadow: none;');
  });

  it('marker classes are wired in the glass views only', () => {
    const layout = readFileSync(resolve(here, '../components/Layout.tsx'), 'utf8');
    expect(layout).toContain('glass-refined-shell');
    for (const view of ['Dashboard', 'Assets', 'Tickets']) {
      const src = readFileSync(resolve(here, `../views/${view}.tsx`), 'utf8');
      expect(src, view).toContain('glass-refined space-y-');
    }
  });
});

describe('P4-A refined glass contrast (>= 4.5:1 worst case)', () => {
  // Worst light composite: rgba(255,255,255,.68) over the darkest
  // dir-b gradient blob (#9DBEEA). Worst dark composite:
  // rgb(15,23,42,.72) over the lightest plausible dark backdrop.
  const lightBg = compositeOver([255, 255, 255], 0.68, hexToRgb('#9DBEEA'));
  const darkBg = compositeOver([15, 23, 42], 0.72, [30, 41, 59]);
  const lightSolid: [number, number, number] = [255, 255, 255];
  const darkSolid = hexToRgb('#0F172A');

  it.each(['--glass-refined-ink', '--glass-refined-secondary', '--glass-refined-muted', '--glass-refined-accent'])(
    'light %s clears 4.5:1 on glass and on the solid drawer',
    (name) => {
      const fg = hexToRgb(token(name, 0));
      expect(contrast(fg, lightBg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(fg, lightSolid)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(['--glass-refined-ink', '--glass-refined-secondary', '--glass-refined-muted', '--glass-refined-accent'])(
    'dark %s clears 4.5:1 on glass and on the solid drawer',
    (name) => {
      const fg = hexToRgb(token(name, 1));
      expect(contrast(fg, darkBg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(fg, darkSolid)).toBeGreaterThanOrEqual(4.5);
    },
  );
});
