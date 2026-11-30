import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Settings from './Settings';
import type { OAuthConfig, OAuthConfigUpdate } from '@/api/types';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly:
// with several tests per file one render would otherwise leak into the next.
afterEach(cleanup);
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

const OAUTH_CFG: OAuthConfig = {
  provider: 'google',
  enabled: false,
  client_id: '',
  has_secret: false,
  allowed_domains: [],
};

// Per-test server config + captured PUT payloads (R3-FE-01).
let mockCfg: OAuthConfig = OAUTH_CFG;
let mockFail = false;
const updateCalls: OAuthConfigUpdate[] = [];

beforeEach(() => {
  mockCfg = OAUTH_CFG;
  mockFail = false;
  updateCalls.length = 0;
});

// Live queries stubbed; getCachedUser stays real (localStorage-backed).
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getOAuthAdmin: () => (mockFail ? Promise.reject(new Error('boom')) : Promise.resolve(mockCfg)),
    updateOAuthAdmin: (input: OAuthConfigUpdate) => {
      updateCalls.push(input);
      return Promise.resolve({ ...mockCfg, ...input });
    },
  };
});

function renderSettings() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/settings']}>
        <Settings />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Settings OAuth (task 8)', () => {
  it('masks the oauth client secret with a show/hide toggle', async () => {
    renderSettings();
    const secret = await screen.findByLabelText(/oauth client secret/i);
    expect(secret).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: /show secret/i }));
    expect(secret).toHaveAttribute('type', 'text');
    fireEvent.click(screen.getByRole('button', { name: /hide secret/i }));
    expect(secret).toHaveAttribute('type', 'password');
  });

  it('copies the authorized redirect uri with confirmation', async () => {
    renderSettings();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    fireEvent.click(await screen.findByRole('button', { name: /copy.*redirect/i }));
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/auth/oauth/callback'),
    );
    expect(await screen.findByText(/copied/i)).toBeInTheDocument();
  });

  it('uses a generic allowed-domains placeholder', async () => {
    renderSettings();
    const input = await screen.findByLabelText(/allowed domains/i);
    expect(input).toHaveAttribute(
      'placeholder',
      expect.not.stringContaining('sonalapparels.in'),
    );
    expect(input).toHaveAttribute('placeholder', 'example.com');
  });
});

describe('Settings OAuth hydration (R3-FE-01)', () => {
  const ENABLED_CFG: OAuthConfig = {
    provider: 'google',
    enabled: true,
    client_id: '12345-xxxx.apps.googleusercontent.com',
    has_secret: true,
    allowed_domains: ['example.com', 'corp.example'],
  };

  it('hydrates toggle + fields from an enabled server config', async () => {
    mockCfg = ENABLED_CFG;
    renderSettings();
    // The enabled notice renders iff `enabled ?? cfg.enabled` is true —
    // the exact signal the dead `??` fallback broke (always showed OFF).
    expect(await screen.findByText(/SSO is enabled/)).toBeInTheDocument();
    expect(
      await screen.findByDisplayValue('12345-xxxx.apps.googleusercontent.com'),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue('example.com, corp.example')).toBeInTheDocument();
  });

  it('untouched Save sends the server values back (no wipe)', async () => {
    mockCfg = ENABLED_CFG;
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: /save configuration/i }));
    await waitFor(() => expect(updateCalls).toHaveLength(1));
    expect(updateCalls[0]).toEqual({
      enabled: true,
      client_id: '12345-xxxx.apps.googleusercontent.com',
      client_secret: undefined,
      allowed_domains: ['example.com', 'corp.example'],
    });
  });

  it('shows Retry instead of the form when the config load fails', async () => {
    mockFail = true;
    renderSettings();
    expect(await screen.findByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save configuration/i })).not.toBeInTheDocument();
  });
});
