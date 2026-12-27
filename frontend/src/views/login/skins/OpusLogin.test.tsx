import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import OpusLogin from './OpusLogin';
import Login from '@/views/Login';
import * as api from '@/api/client';
import { setThemeModeLocal } from '@/lib/theme';
import { skinForTheme } from '@/lib/theme-registry';

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getOAuthStatus: () => Promise.resolve({ enabled: true, client_id_set: true, demo_enabled: true }),
    login: vi.fn(),
    demoLogin: vi.fn(),
  };
});

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.className = '';
  document.documentElement.removeAttribute('data-family');
  window.history.pushState(null, '', '/');
  vi.restoreAllMocks();
});

const wrap = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );

describe('opus login skin', () => {
  it('carries every auth path (email/password, SSO, forgot, demo)', async () => {
    const { container } = wrap(<OpusLogin />);
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    // Exact: the show/hide toggle is also labelled "... password".
    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in' })).toHaveAttribute('type', 'submit');
    // Audit #22: the primary submit carries the standard-size hook (44px).
    expect(screen.getByRole('button', { name: 'Sign in' }).className).toContain('op-auth-submit');
    expect(await screen.findByRole('button', { name: 'Use demo account' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /forgot/i })).toHaveAttribute('href', '/forgot-password');
    const oauth = await screen.findByRole('link', { name: /google/i });
    expect(oauth).toHaveAttribute('href', '/api/v1/auth/oauth/start');

    // Opus auth card, no glass/effects from the legacy skin.
    expect(container.querySelector('.op-login')).not.toBeNull();
    expect(container.querySelector('.op-authcard')).not.toBeNull();
    expect(container.querySelector('.glass-card')).toBeNull();
    expect(container.querySelector('.ab-mesh, .ab-blobs, .ab-particles')).toBeNull();
    expect(container.textContent).not.toMatch(/argon2/i);
  });

  it('password eye toggles visibility', async () => {
    wrap(<OpusLogin />);
    const pw = await screen.findByLabelText(/^password$/i);
    expect(pw).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: /show password/i }));
    expect(pw).toHaveAttribute('type', 'text');
    fireEvent.click(screen.getByRole('button', { name: /hide password/i }));
    expect(pw).toHaveAttribute('type', 'password');
  });

  it('pending freezes the inputs and the password eye toggle, not only submit', async () => {
    vi.mocked(api.login).mockReturnValue(new Promise(() => {}));
    wrap(<OpusLogin />);
    const email = await screen.findByLabelText(/email/i);
    const pw = screen.getByLabelText(/^password$/i);
    fireEvent.change(email, { target: { value: 'a@b.c' } });
    fireEvent.change(pw, { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(api.login).toHaveBeenCalled());
    expect(email).toBeDisabled();
    expect(pw).toBeDisabled();
    expect(screen.getByRole('button', { name: /show password/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled();
  });

  it('auth failure renders the generic sentence in a role="alert"', async () => {
    vi.mocked(api.login).mockRejectedValue(new Error('invalid_credentials'));
    wrap(<OpusLogin />);
    fireEvent.change(await screen.findByLabelText(/email/i), { target: { value: 'a@b.c' } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Invalid email or password.');
    expect(alert.querySelector('svg')).not.toBeNull();
  });

  it('?error=sso_* surfaces the SSO flash in role="status"', async () => {
    window.history.pushState(null, '', '/login?error=sso_failed');
    wrap(<OpusLogin />);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'SSO sign-in failed — try again or use your password.',
    );
  });

  it('skin mapping: opus modes route to the opus skin, every other skin unchanged', () => {
    expect(skinForTheme('opus-light')).toBe('opus');
    expect(skinForTheme('opus-dark')).toBe('opus');
    expect(skinForTheme('calm-light')).toBe('calm');
    expect(skinForTheme('ops-console')).toBe('console');
    expect(skinForTheme('neu-light')).toBe('neu');
    expect(skinForTheme('clarity')).toBe('clarity');
    expect(skinForTheme('clarity-dark')).toBe('clarity');
    expect(skinForTheme('paper')).toBe('paper');
    expect(skinForTheme('light')).toBe('legacy');
  });

  // A8 theme-mode trap: a bare /login visit resolves calm-light (the
  // default), so the routing cases must PRESET localStorage itms_theme.
  it('Login routes preset opus-light and opus-dark to OpusLogin, calm-light stays calm', async () => {
    setThemeModeLocal('opus-light');
    const light = wrap(<Login />);
    expect(await screen.findByRole('heading', { name: 'Sign in to ITMS' })).toBeInTheDocument();
    expect(light.container.querySelector('.op-login')).not.toBeNull();
    expect(light.container.querySelector('.calm-login')).toBeNull();
    cleanup();

    setThemeModeLocal('opus-dark');
    const dark = wrap(<Login />);
    expect(await screen.findByRole('heading', { name: 'Sign in to ITMS' })).toBeInTheDocument();
    expect(dark.container.querySelector('.op-login')).not.toBeNull();
    cleanup();

    setThemeModeLocal('calm-light');
    const calm = wrap(<Login />);
    expect(await screen.findByRole('heading', { name: 'Sign in to ITMS' })).toBeInTheDocument();
    expect(calm.container.querySelector('.op-login')).toBeNull();
    expect(calm.container.querySelector('.calm-login')).not.toBeNull();
  });
});
