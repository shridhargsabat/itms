import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/api/client';
import type { OAuthStatus } from '@/api/types';
import CalmLogin from './CalmLogin';
import LegacyLogin from './LegacyLogin';
import ConsoleLogin from './ConsoleLogin';
import ClarityLogin from './ClarityLogin';
import PaperLogin from './PaperLogin';
import BoldLogin from './BoldLogin';
import ShellLogin from './ShellLogin';
import TerminalLogin from './TerminalLogin';
import NeuLogin from './NeuLogin';
import OpusLogin from './OpusLogin';

// Go-live B1: prod runs DEMO_LOGIN_ENABLED=false, so POST /auth/demo 404s
// there and every login skin must hide its demo affordance unless the
// oauth-status payload explicitly carries demo_enabled: true.
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, getOAuthStatus: vi.fn() };
});

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);
beforeEach(() => {
  vi.mocked(api.getOAuthStatus).mockReset();
});

const wrap = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );

const status = (demo_enabled?: boolean): OAuthStatus => ({
  enabled: true,
  provider: 'google',
  client_id_set: true,
  ...(demo_enabled === undefined ? {} : { demo_enabled }),
});

const SKINS: Array<[string, React.ReactNode]> = [
  ['CalmLogin', <CalmLogin />],
  ['LegacyLogin', <LegacyLogin />],
  ['ConsoleLogin', <ConsoleLogin />],
  ['ClarityLogin', <ClarityLogin />],
  ['PaperLogin', <PaperLogin />],
  ['BoldLogin', <BoldLogin />],
  ['ShellLogin', <ShellLogin />],
  ['TerminalLogin', <TerminalLogin />],
  ['NeuLogin', <NeuLogin />],
  ['OpusLogin', <OpusLogin />],
];

describe('demo affordance gating (demo_enabled from oauth status)', () => {
  it.each(SKINS)('%s shows the demo button when demo_enabled is true', async (_name, ui) => {
    vi.mocked(api.getOAuthStatus).mockResolvedValue(status(true));
    wrap(ui);
    expect(await screen.findByRole('button', { name: /demo/i })).toBeInTheDocument();
  });

  it.each(SKINS)('%s hides the demo button when demo_enabled is false', async (_name, ui) => {
    vi.mocked(api.getOAuthStatus).mockResolvedValue(status(false));
    wrap(ui);
    // SSO link renders from the same payload, so its presence proves the
    // status query has settled before we assert the demo button is gone.
    expect(await screen.findByRole('link', { name: /google/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /demo/i })).toBeNull();
  });

  it.each(SKINS)('%s hides the demo button when demo_enabled is absent', async (_name, ui) => {
    vi.mocked(api.getOAuthStatus).mockResolvedValue(status());
    wrap(ui);
    expect(await screen.findByRole('link', { name: /google/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /demo/i })).toBeNull();
  });
});
