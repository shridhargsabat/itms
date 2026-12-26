import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setThemePref } from '@/api/client';
import {
  consumeLoginThemeChoice,
  getThemeFamily,
  getThemeMode,
  hydrateThemeFromUser,
  markLoginThemeChoice,
  setThemeMode,
  setThemeModeLocal,
  syncThemeAfterLogin,
} from '@/lib/theme';

vi.mock('@/api/client', () => ({ setThemePref: vi.fn(() => Promise.resolve({ ok: true })) }));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.className = '';
  vi.mocked(setThemePref).mockClear();
});

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.className = '';
});

/**
 * Task 16 (UI-15): the theme picked on /login must survive authentication —
 * the dashboard must boot in the chosen theme with no flash back to the
 * default. Adapted from the brief's sketch to the real theme.ts API
 * (setThemeModeLocal / getThemeMode + the login-choice handshake).
 */
describe('login theme persistence', () => {
  it('dashboard initializes with the theme chosen on login', async () => {
    setThemeModeLocal('dark'); // as LoginThemeMenu would
    markLoginThemeChoice();
    // as login success would (server still holds the stale never-chosen default)
    await syncThemeAfterLogin({ theme: 'light' });
    expect(getThemeMode()).toBe('dark'); // as app boot would read
    // ...and the choice is pushed up so it sticks across devices/reloads
    expect(vi.mocked(setThemePref)).toHaveBeenCalledWith('dark');
  });

  it('server pref still wins when no theme was chosen on login', async () => {
    setThemeModeLocal('dark'); // stale local cache, no explicit login choice
    await syncThemeAfterLogin({ theme: 'paper' });
    expect(getThemeMode()).toBe('paper');
    expect(vi.mocked(setThemePref)).not.toHaveBeenCalled();
  });

  it('persists through the existing itms_theme key only (no second key)', () => {
    setThemeModeLocal('terminal');
    expect(localStorage.getItem('itms_theme')).toBe('terminal');
    expect(getThemeMode()).toBe('terminal');
    const themeKeys = Object.keys(localStorage).filter((k) => k.toLowerCase().includes('theme'));
    expect(themeKeys).toEqual(['itms_theme']);
  });

  it('login choice is single-shot: consumed exactly once', () => {
    expect(consumeLoginThemeChoice()).toBe(false);
    markLoginThemeChoice();
    expect(consumeLoginThemeChoice()).toBe(true);
    expect(consumeLoginThemeChoice()).toBe(false);
  });

  it('pre-auth theme selection performs no network call', () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    try {
      setThemeModeLocal('dark');
      markLoginThemeChoice();
      expect(consumeLoginThemeChoice()).toBe(true);
      expect(spy).not.toHaveBeenCalled();
      expect(vi.mocked(setThemePref)).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('hydrateThemeFromUser keeps its server-wins semantics (cross-device sync)', () => {
    setThemeModeLocal('dark');
    hydrateThemeFromUser({ theme: 'console' });
    expect(getThemeMode()).toBe('console');
  });
});

describe('design-family axis', () => {
  it('calm-light sets data-family=calm with the clarity base classes and round-trips', () => {
    setThemeModeLocal('calm-light');
    expect(getThemeMode()).toBe('calm-light');
    expect(getThemeFamily()).toBe('calm');
    expect(document.documentElement.getAttribute('data-family')).toBe('calm');
    expect(document.documentElement.classList.contains('theme-clarity')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('ops-console sets data-family=console with dark + console classes', () => {
    setThemeModeLocal('ops-console');
    expect(getThemeMode()).toBe('ops-console');
    expect(getThemeFamily()).toBe('console');
    expect(document.documentElement.getAttribute('data-family')).toBe('console');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.classList.contains('theme-console')).toBe(true);
  });

  it('neu-light sets data-family=neu with no skin classes and light scheme', () => {
    setThemeModeLocal('neu-light');
    expect(getThemeMode()).toBe('neu-light');
    expect(getThemeFamily()).toBe('neu');
    expect(document.documentElement.getAttribute('data-family')).toBe('neu');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.classList.contains('theme-clarity')).toBe(false);
    expect(document.documentElement.classList.contains('theme-console')).toBe(false);
  });

  it('opus-light sets data-family=opus with no skin classes; opus-dark adds .dark', () => {
    setThemeModeLocal('opus-light');
    expect(getThemeMode()).toBe('opus-light');
    expect(getThemeFamily()).toBe('opus');
    expect(document.documentElement.getAttribute('data-family')).toBe('opus');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    setThemeModeLocal('opus-dark');
    expect(getThemeMode()).toBe('opus-dark');
    expect(getThemeFamily()).toBe('opus');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('existing modes keep data-family=glass (zero visual change by default)', () => {
    setThemeModeLocal('light');
    expect(getThemeFamily()).toBe('glass');
    expect(document.documentElement.getAttribute('data-family')).toBe('glass');
  });

  it('unknown stored values resolve to the default (opus-light / opus family)', () => {
    localStorage.setItem('itms_theme', 'banana');
    expect(getThemeMode()).toBe('opus-light');
    expect(getThemeFamily()).toBe('opus');
  });

  it('a fresh client (no localStorage, no server pref) boots into opus-light', () => {
    expect(localStorage.getItem('itms_theme')).toBeNull();
    expect(getThemeMode()).toBe('opus-light');
    expect(getThemeFamily()).toBe('opus');
    hydrateThemeFromUser(null);
    expect(getThemeMode()).toBe('opus-light');
    expect(getThemeFamily()).toBe('opus');
  });

  it('existing stored prefs are still honoured verbatim (no remap to the new default)', () => {
    for (const stored of ['light', 'dark', 'ops-console', 'system', 'calm-light'] as const) {
      localStorage.setItem('itms_theme', stored);
      expect(getThemeMode()).toBe(stored);
    }
    localStorage.setItem('itms_theme', 'light');
    expect(getThemeFamily()).toBe('glass');
    localStorage.setItem('itms_theme', 'dark');
    expect(getThemeFamily()).toBe('glass');
  });

  it('server hydration round-trips a design-family pref', () => {
    hydrateThemeFromUser({ theme: 'ops-console' });
    expect(getThemeMode()).toBe('ops-console');
    expect(getThemeFamily()).toBe('console');
    expect(document.documentElement.getAttribute('data-family')).toBe('console');
  });

  it('setThemeMode pushes the design-family value to the server pref', () => {
    setThemeMode('calm-light');
    expect(vi.mocked(setThemePref)).toHaveBeenCalledWith('calm-light');
    expect(localStorage.getItem('itms_theme')).toBe('calm-light');
  });

  it('re-selecting the already-stored mode fires no pointless PUT (R3-FE-40)', () => {
    setThemeModeLocal('dark');
    vi.mocked(setThemePref).mockClear();
    setThemeMode('dark'); // Day/Night re-click on the already-active side
    expect(vi.mocked(setThemePref)).not.toHaveBeenCalled();
    setThemeMode('light'); // a real change still pushes
    expect(vi.mocked(setThemePref)).toHaveBeenCalledWith('light');
  });
});
