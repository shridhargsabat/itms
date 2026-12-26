import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ThemeManager, { THEMES } from './ThemeManager';
import { THEME_REGISTRY, type ThemeMode } from '@/lib/theme-registry';

afterEach(cleanup);

describe('theme manager preview chip', () => {
  // NOTE: resolved via fileURLToPath (not `new URL(..., import.meta.url)`)
  // because Vite rewrites that pattern as a bundled-asset import.
  const src = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), 'ThemeManager.tsx'),
    'utf8',
  );
  it('renders the check chip ink from var(--t-on-accent), never hardcoded white', () => {
    // The chip sits on var(--t-accent): hardcoded #ffffff is unreadable on
    // bold lime / terminal green / console emerald.
    expect(src).toContain('var(--t-on-accent)');
    expect(src).not.toMatch(/color:\s*'#ffffff'/);
  });
});

describe('theme manager entries', () => {
  it('covers every registry mode exactly once (all 17)', () => {
    const values = THEMES.map((t) => t.value).sort();
    const registry = (Object.keys(THEME_REGISTRY) as ThemeMode[]).sort();
    expect(registry).toHaveLength(17);
    expect(values).toEqual(registry);
  });
  it('previews clarity with opaque wrapper classes and no glass', () => {
    const light = THEMES.find((t) => t.value === 'clarity')!;
    const dark = THEMES.find((t) => t.value === 'clarity-dark')!;
    expect(light.wrapperClass).toBe('theme-clarity');
    expect(light.glass).toBe(false);
    expect(dark.wrapperClass).toBe('dark theme-clarity-dark');
    expect(dark.glass).toBe(false);
  });
  it('previews the design-family entries with their base-skin wrappers', () => {
    const calm = THEMES.find((t) => t.value === 'calm-light')!;
    const ops = THEMES.find((t) => t.value === 'ops-console')!;
    expect(calm.label).toBe('Calm');
    expect(calm.wrapperClass).toBe('theme-clarity');
    expect(calm.glass).toBe(false);
    expect(ops.label).toBe('Console (Ops)');
    expect(ops.wrapperClass).toBe('dark theme-console');
    expect(ops.glass).toBe(false);
  });
});

describe('theme manager picker (design families)', () => {
  it('renders the Design group with Calm and Console (Ops) entries', () => {
    localStorage.clear();
    render(<ThemeManager open onClose={vi.fn()} />);
    expect(screen.getByText('Design')).toBeInTheDocument();
    expect(screen.getByText('Calm')).toBeInTheDocument();
    expect(screen.getByText('Console (Ops)')).toBeInTheDocument();
    expect(screen.getByText('Neu')).toBeInTheDocument();
    expect(screen.getByText('Opus')).toBeInTheDocument();
    expect(screen.getByText('Opus Dark')).toBeInTheDocument();
    // One radio card per registry mode.
    expect(screen.getAllByRole('radio')).toHaveLength(17);
  });

  it('selecting Calm and applying persists calm-light to the itms_theme key', () => {
    localStorage.clear();
    const onClose = vi.fn();
    render(<ThemeManager open onClose={onClose} />);
    fireEvent.click(screen.getByText('Calm'));
    fireEvent.click(screen.getByRole('button', { name: /apply theme/i }));
    expect(localStorage.getItem('itms_theme')).toBe('calm-light');
    expect(document.documentElement.getAttribute('data-family')).toBe('calm');
    expect(onClose).toHaveBeenCalled();
  });
});
