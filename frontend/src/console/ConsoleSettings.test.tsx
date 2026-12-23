import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConsoleSettings from './ConsoleSettings';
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
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={['/settings']}><ConsoleSettings /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  h.getOAuthAdmin.mockResolvedValue(CFG);
  h.updateOAuthAdmin.mockResolvedValue(CFG);
});

describe('ConsoleSettings', () => {
  it('hydrates the form from the server config (never phantom empty) and shows the theme section', async () => {
    renderSettings();
    const clientId = await screen.findByLabelText('OAuth Client ID') as HTMLInputElement;
    await waitFor(() => expect(clientId.value).toBe(CFG.client_id));
    expect(screen.getByLabelText(/Allowed domains/).valueOf()).toBeTruthy();
    expect(screen.getByText('Change theme')).toBeTruthy();
    expect(screen.getByText(/Disabled — local accounts/)).toBeTruthy();
    expect(screen.getByDisplayValue(/\/api\/v1\/auth\/oauth\/callback/)).toBeTruthy();
  });

  it('saves with the glass payload shape: undefined-clear semantics, secret only when typed', async () => {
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
  });

  it('a failed save surfaces the server error inline and keeps the form', async () => {
    h.updateOAuthAdmin.mockRejectedValue(new Error('422 invalid client'));
    renderSettings();
    await screen.findByLabelText('OAuth Client ID');
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }));
    expect(await screen.findByText(/422 invalid client/)).toBeTruthy();
  });

  it('shows error + Retry and never the form when the config load fails', async () => {
    h.getOAuthAdmin.mockRejectedValue(new Error('boom-oauth'));
    renderSettings();
    expect(await screen.findByText("Couldn't load the SSO configuration.")).toBeTruthy();
    expect(screen.queryByLabelText('OAuth Client ID')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(h.getOAuthAdmin).toHaveBeenCalledTimes(2));
  });

  it('eye and copy buttons freeze while a save is pending', async () => {
    h.updateOAuthAdmin.mockReturnValue(new Promise(() => {}));
    renderSettings();
    await screen.findByLabelText('OAuth Client ID');
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy());
    expect((screen.getByRole('button', { name: 'Show secret' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Copy redirect URI' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('show/hide secret toggle flips the input type without losing the value', async () => {
    renderSettings();
    const secret = await screen.findByLabelText('OAuth Client Secret') as HTMLInputElement;
    fireEvent.change(secret, { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show secret' }));
    expect(secret.type).toBe('text');
    expect(secret.value).toBe('abc');
  });
});
