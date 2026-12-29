import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * C13 CSS pins: families-motion.css is token-driven (no bespoke
 * keyframes, no raw durations, no width/margin transitions), and the
 * glass Layout sidebar no longer layout-animates. The false View
 * Transitions comment must stay corrected.
 */
const here = dirname(fileURLToPath(import.meta.url));
const familiesCss = readFileSync(resolve(here, 'families-motion.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);
const layoutTsx = readFileSync(resolve(here, '../components/Layout.tsx'), 'utf8');

describe('families-motion.css pins (C13)', () => {
  it('adds no bespoke keyframes and no raw millisecond durations', () => {
    expect(familiesCss).not.toContain('@keyframes');
    expect(familiesCss).not.toMatch(/\d+ms/);
  });

  it('never transitions width or margin', () => {
    expect(familiesCss).not.toMatch(/transition[^;]*(width|margin)/);
  });

  it('binds every non-opus family to the shared tempo tokens', () => {
    expect(familiesCss).toContain('[data-family="calm"]');
    expect(familiesCss).toContain('[data-family="console"]');
    expect(familiesCss).toContain('[data-family="neu"]');
    expect(familiesCss).toContain('var(--mo-fast)');
    expect(familiesCss).toContain('var(--mo-instant)');
  });
});

describe('glass Layout sidebar pins (C13, plan M16)', () => {
  it('sidebar and main carry no width/margin layout transition', () => {
    expect(layoutTsx).not.toContain('transition-all');
  });

  it('the false View Transitions crossfade comment stays corrected', () => {
    expect(layoutTsx).not.toContain('View Transitions provides the crossfade');
    expect(layoutTsx).toContain('No View Transition API is used');
  });
});
