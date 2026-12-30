import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusPortalApps from './OpusPortalApps';
import type { AppCheckResult } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
});

const h = vi.hoisted(() => ({ getPortalApps: vi.fn(), createPortalTicket: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

const ROWS: AppCheckResult[] = [
  { name: 'Slack', what: 'SUBSCRIPTION', verdict: 'YES', reason: 'Approved for work.' },
  { name: 'TorrentClient', what: 'file sharing', verdict: 'NO', reason: 'Please stop using it.' },
  { name: 'MysteryAI', what: '', verdict: 'NOT_YET', reason: 'Nobody has checked it yet.' },
];

function renderApps() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <OpusPortalApps />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'ada@x.com', name: 'Ada', role: 'EMPLOYEE', department: 'IT' }));
  h.getPortalApps.mockResolvedValue(ROWS);
  h.createPortalTicket.mockResolvedValue({ id: 't-new' });
});

describe('OpusPortalApps', () => {
  it('loads the whole catalogue on empty q with API verdict reasons verbatim', async () => {
    renderApps();
    expect(await screen.findByText('Slack')).toBeTruthy();
    expect(h.getPortalApps).toHaveBeenCalledWith('');
    expect(screen.getByText('Yes')).toBeTruthy();
    expect(screen.getByText('No')).toBeTruthy();
    expect(screen.getByText('Not yet')).toBeTruthy();
    // fin3/N9: the raw licence-type code renders as its human label.
    expect(screen.getByText(/Subscription\. Approved for work\./)).toBeTruthy();
    expect(screen.queryByText(/SUBSCRIPTION/)).toBeNull();
    expect(screen.getByText('Nobody has checked it yet.')).toBeTruthy();
  });

  it('unknown app (non-empty q, no rows) offers Ask IT with preset subject', async () => {
    h.getPortalApps.mockImplementation(async (q: string) => (q.trim() ? [] : ROWS));
    renderApps();
    await screen.findByText('Slack');
    fireEvent.change(screen.getByLabelText('App name'), { target: { value: 'Frobnicate' } });
    expect(await screen.findByText(/IT has not checked “Frobnicate”/, undefined, { timeout: 3000 })).toBeTruthy();
    await waitFor(() => expect(h.getPortalApps).toHaveBeenCalledWith('Frobnicate'), { timeout: 3000 });
    fireEvent.click(screen.getByRole('button', { name: 'Ask IT to check it' }));
    expect(await screen.findByDisplayValue('Can we use Frobnicate?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send to IT' }));
    await waitFor(() => expect(h.createPortalTicket).toHaveBeenCalled());
    expect(h.createPortalTicket.mock.calls[0][0]).toEqual(
      expect.objectContaining({ title: 'Can we use Frobnicate?', ticket_type: 'SERVICE_REQUEST' }),
    );
  });

  it('empty catalogue on empty q shows honest empty copy', async () => {
    h.getPortalApps.mockResolvedValue([]);
    renderApps();
    expect(await screen.findByText('Nothing to check yet')).toBeTruthy();
  });
});
