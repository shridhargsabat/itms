import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearSession, exchangeOAuthCode, me, setThemePref } from '@/api/client';
import { getThemeMode, markLoginThemeChoice, setThemeModeLocal } from '@/lib/theme';
import OpusOAuthCallback from './OpusOAuthCallback';
import { setMotionMode } from '@/motion/testing';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);
afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.className = '';
  setMotionMode('off');
});

vi.mock('@/api/client', () => ({
  clearSession: vi.fn(() => Promise.resolve()),
  exchangeOAuthCode: vi.fn(),
  me: vi.fn(),
  setSession: vi.fn(),
  setThemePref: vi.fn(() => Promise.resolve({ ok: true })),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/oauth/callback" element={<OpusOAuthCallback />} />
        <Route path="/" element={<div>home</div>} />
        <Route path="/login" element={<div>login</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

/**
 * Opus parity with views/OAuthCallback.test.tsx: exchange -> replaceState
 * (strip) -> me -> push/hydrate -> navigate('/'), single-use code redeemed
 * once, errors bounce to /login?error=sso_failed instead of a blank page.
 * The loading surface is an Opus status card, never an empty page.
 */
describe('OpusOAuthCallback', () => {
  it('shows an Opus status surface (not a blank page) while the exchange is in flight', async () => {
    vi.mocked(exchangeOAuthCode).mockReturnValue(new Promise(() => {}));
    renderAt('/oauth/callback?code=abc');

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Signing you in…');
    expect(status.className).toContain('op-authcard');
    // C9: the spinner is essential feedback (data-mo-essential) inside the
    // shared Reveal card.
    const spinner = status.querySelector('svg[data-mo-essential]');
    expect(spinner).not.toBeNull();
    expect(spinner?.getAttribute('class') ?? '').toContain('op-spin');
    expect(status.closest('[data-mo-reveal]')).not.toBeNull();
  });

  it('reduced mode keeps the essential spinner and status card present', async () => {
    setMotionMode('reduced');
    vi.mocked(exchangeOAuthCode).mockReturnValue(new Promise(() => {}));
    renderAt('/oauth/callback?code=abc');

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Signing you in…');
    expect(status.querySelector('svg[data-mo-essential]')).not.toBeNull();
    expect(status.closest('[data-mo-reveal]')).toHaveAttribute('data-mo-state', 'static');
  });

  it('strips ?code= via replaceState, pushes the login choice, then mounts /', async () => {
    setThemeModeLocal('dark');
    markLoginThemeChoice();
    vi.mocked(exchangeOAuthCode).mockResolvedValue({ token: 'tok', user: { theme: 'light' } } as never);
    vi.mocked(me).mockResolvedValue({ theme: 'light' } as never); // stale server pref
    const replaceSpy = vi.spyOn(window.history, 'replaceState');

    try {
      renderAt('/oauth/callback?code=single-use');
      expect(await screen.findByText('home')).toBeInTheDocument();

      expect(replaceSpy).toHaveBeenCalledWith(null, '', '/oauth/callback');
      expect(vi.mocked(setThemePref)).toHaveBeenCalledWith('dark');
      expect(vi.mocked(setThemePref)).toHaveBeenCalledTimes(1);
      expect(getThemeMode()).toBe('dark');
      expect(localStorage.getItem('itms_theme')).toBe('dark');
      const stripOrder = replaceSpy.mock.invocationCallOrder[0];
      const pushOrder = vi.mocked(setThemePref).mock.invocationCallOrder[0];
      expect(stripOrder).toBeLessThan(pushOrder);
      expect(vi.mocked(exchangeOAuthCode)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(exchangeOAuthCode)).toHaveBeenCalledWith('single-use');
    } finally {
      replaceSpy.mockRestore();
    }
  });

  it('missing ?code= clears the session and bounces to login with sso_failed', async () => {
    renderAt('/oauth/callback');
    expect(await screen.findByText('login')).toBeInTheDocument();
    expect(vi.mocked(clearSession)).toHaveBeenCalled();
    expect(vi.mocked(exchangeOAuthCode)).not.toHaveBeenCalled();
  });

  it('a failed exchange clears the session and bounces to login (no blank page)', async () => {
    vi.mocked(exchangeOAuthCode).mockRejectedValue(new Error('bad code'));
    renderAt('/oauth/callback?code=stale');
    expect(await screen.findByText('login')).toBeInTheDocument();
    expect(vi.mocked(clearSession)).toHaveBeenCalled();
    expect(vi.mocked(exchangeOAuthCode)).toHaveBeenCalledWith('stale');
  });
});
