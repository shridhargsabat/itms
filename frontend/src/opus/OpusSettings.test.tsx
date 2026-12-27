import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusSettings from './OpusSettings';
import { THEMES } from '@/components/ThemeManager';
import type { OAuthConfig } from '@/api/types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
if (!window.ResizeObserver) {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const CFG: OAuthConfig = { provider: 'google', enabled: false, client_id: 'cid-123.apps.googleusercontent.com', has_secret: true, allowed_domains: ['example.com'] };

const h = vi.hoisted(() => ({ getOAuthAdmin: vi.fn(), updateOAuthAdmin: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

function renderSettings() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={['/settings']}><OpusSettings /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  h.getOAuthAdmin.mockResolvedValue(CFG);
  h.updateOAuthAdmin.mockResolvedValue(CFG);
});

describe('OpusSettings', () => {
  it('hydrates the form from the server config (never phantom empty) and shows the theme section', async () => {
    renderSettings();
    const clientId = await screen.findByLabelText('OAuth Client ID') as HTMLInputElement;
    await waitFor(() => expect(clientId.value).toBe(CFG.client_id));
    expect((screen.getByLabelText(/Allowed domains/) as HTMLInputElement).value).toBe('example.com');
    expect(screen.getByText('Change theme')).toBeTruthy();
    expect(screen.getByText(/Disabled — local accounts/)).toBeTruthy();
    expect(screen.getByDisplayValue(new RegExp(`${window.location.origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/api/v1/auth/oauth/callback`))).toBeTruthy();
    // Write-only secret: never rendered back, masked placeholder via has_secret.
    const secret = screen.getByLabelText('OAuth Client Secret') as HTMLInputElement;
    expect(secret.value).toBe('');
    expect(secret.placeholder).toBe('•••••••• (leave blank to keep)');
    expect(secret.type).toBe('password');
  });

  it('an untouched Save round-trips the server values (undefined-override hydration, R3-FE-01)', async () => {
    renderSettings();
    await screen.findByLabelText('OAuth Client ID');
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }));
    await waitFor(() => expect(h.updateOAuthAdmin).toHaveBeenCalled());
    const payload = h.updateOAuthAdmin.mock.calls[0][0];
    expect(payload.enabled).toBe(false);
    expect(payload.client_id).toBe(CFG.client_id);
    expect(payload.client_secret).toBeUndefined();
    expect(payload.allowed_domains).toEqual(['example.com']);
  });

  it('saves with the glass payload shape: toggle on, typed secret sent, Saved. shown', async () => {
    renderSettings();
    await screen.findByLabelText('OAuth Client ID');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Google sign-in enabled' }));
    expect(screen.getByText(/SSO is enabled/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('OAuth Client Secret'), { target: { value: 'GOCSPX-new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }));
    await waitFor(() => expect(h.updateOAuthAdmin).toHaveBeenCalled());
    const payload = h.updateOAuthAdmin.mock.calls[0][0];
    expect(payload.enabled).toBe(true);
    expect(payload.client_secret).toBe('GOCSPX-new');
    expect(payload.allowed_domains).toEqual(['example.com']);
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(screen.getByText('Saved.').closest('[role="status"]')).toBeTruthy();
  });

  it('allowed domains are split on commas, trimmed, and empties dropped', async () => {
    renderSettings();
    await screen.findByLabelText('OAuth Client ID');
    fireEvent.change(screen.getByLabelText(/Allowed domains/), { target: { value: ' a.com , , b.com ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }));
    await waitFor(() => expect(h.updateOAuthAdmin).toHaveBeenCalled());
    expect(h.updateOAuthAdmin.mock.calls[0][0].allowed_domains).toEqual(['a.com', 'b.com']);
  });

  it('a failed save surfaces the server error inline (role=alert) and keeps the form', async () => {
    h.updateOAuthAdmin.mockRejectedValue(new Error('422 invalid client'));
    renderSettings();
    await screen.findByLabelText('OAuth Client ID');
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('422 invalid client');
    expect(screen.getByLabelText('OAuth Client ID')).toBeTruthy();
  });

  it('shows error + Retry and never the form when the config load fails', async () => {
    h.getOAuthAdmin.mockRejectedValue(new Error('boom-oauth'));
    renderSettings();
    expect(await screen.findByText("Couldn't load the SSO configuration.")).toBeTruthy();
    expect(screen.getByText("Couldn't load the SSO configuration.").closest('[role="alert"]')).toBeTruthy();
    expect(screen.queryByLabelText('OAuth Client ID')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(h.getOAuthAdmin).toHaveBeenCalledTimes(2));
  });

  it('all controls freeze while a save is pending (inputs, eye, copy, toggle)', async () => {
    h.updateOAuthAdmin.mockReturnValue(new Promise(() => {}));
    renderSettings();
    await screen.findByLabelText('OAuth Client ID');
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy());
    expect((screen.getByRole('button', { name: 'Show secret' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Copy redirect URI' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText('OAuth Client ID') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('OAuth Client Secret') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText(/Allowed domains/) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('checkbox', { name: 'Google sign-in enabled' }) as HTMLInputElement).disabled).toBe(true);
  });

  it('show/hide secret toggle flips the input type without losing the value', async () => {
    renderSettings();
    const secret = await screen.findByLabelText('OAuth Client Secret') as HTMLInputElement;
    fireEvent.change(secret, { target: { value: 'abc' } });
    const eye = screen.getByRole('button', { name: 'Show secret' });
    expect(eye.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(eye);
    expect(secret.type).toBe('text');
    expect(secret.value).toBe('abc');
    fireEvent.click(screen.getByRole('button', { name: 'Hide secret' }));
    expect(secret.type).toBe('password');
    expect(secret.value).toBe('abc');
  });

  it('copy button writes the redirect URI to the clipboard and confirms Copied', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderSettings();
    await screen.findByLabelText('OAuth Client ID');
    fireEvent.click(screen.getByRole('button', { name: 'Copy redirect URI' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/api/v1/auth/oauth/callback`));
    expect(await screen.findByText('Copied')).toBeTruthy();
  });

  it('shows the setup steps above the Save button inside the SSO form (audit #19), and the Opus theme says plum not magenta', async () => {
    renderSettings();
    await screen.findByLabelText('OAuth Client ID');
    const steps = screen.getByText(/Setup: Google Cloud Console/);
    const saveBtn = screen.getByRole('button', { name: 'Save configuration' });
    // Steps precede Save in DOM order and live inside the same form.
    expect(steps.compareDocumentPosition(saveBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(steps.closest('form')).toBeTruthy();
    expect(saveBtn.closest('form')).toBe(steps.closest('form'));
    const opus = THEMES.find((t) => t.value === 'opus-light');
    expect(opus?.description).toContain('plum accent');
    expect(opus?.description).not.toContain('magenta');
  });

  it('Change theme opens the shared ThemeManager modal', async () => {
    renderSettings();
    await screen.findByLabelText('OAuth Client ID');
    fireEvent.click(screen.getByRole('button', { name: 'Change theme' }));
    expect(await screen.findByText('Theme manager')).toBeTruthy();
  });
});
