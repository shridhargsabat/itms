import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusPortalHome from './OpusPortalHome';
import type { Asset, PortalSummary } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
});

const h = vi.hoisted(() => ({
  getPortalSummary: vi.fn(),
  listKbArticles: vi.fn(),
  suggestArticles: vi.fn(),
  createPortalTicket: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

function asset(over: Partial<Asset>): Asset {
  return {
    id: 'a1', asset_tag: 'LAP-1', name: 'ThinkPad X1', category: 'LAPTOP', serial_number: 'SN1',
    status: 'ASSIGNED', assigned_to_user_id: 'u1', assigned_user_name: 'Ada', specs: {},
    purchase_date: null, warranty_expiry: '2030-01-01', unit_cost: null, expected_eol: '2031-01-01',
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ...over,
  };
}

function summary(over: Partial<PortalSummary> = {}): PortalSummary {
  return {
    user: { id: 'u1', name: 'Ada Lovelace', email: 'ada@x.com', department: 'IT' },
    devices: [asset({})],
    seats: [],
    open_requests: 1,
    recent_tickets: [
      { id: 't1', ticket_number: 'INC-1', title: 'VPN drops', status: 'OPEN', priority: 'MEDIUM', updated_at: '2026-12-20T00:00:00Z' },
      { id: 't2', ticket_number: 'INC-2', title: 'Old solved', status: 'RESOLVED', priority: 'LOW', updated_at: '2026-12-19T00:00:00Z' },
    ],
    onboarding: null,
    ...over,
  };
}

const ARTICLES = {
  items: [
    { id: 'k1', ticket_type: 'INCIDENT', title: 'Fix VPN drops', body: 'Step one text.\n\nStep two text.', source_ticket_id: null, created_by: null, updated_by: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
    { id: 'k2', ticket_type: 'INCIDENT', title: 'Reset password', body: 'Use the reset link.', source_ticket_id: null, created_by: null, updated_by: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
  ],
  total: 2,
};

function renderHome() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/portal']}>
        <OpusPortalHome />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'ada@x.com', name: 'Ada Lovelace', role: 'EMPLOYEE', department: 'IT' }));
  h.getPortalSummary.mockResolvedValue(summary());
  h.listKbArticles.mockResolvedValue(ARTICLES);
  h.suggestArticles.mockResolvedValue(ARTICLES.items);
  h.createPortalTicket.mockResolvedValue({ id: 't-new', ticket_number: 'INC-9' });
});

describe('OpusPortalHome', () => {
  it('greets by first name, lists only open recent requests with number+date, and the device shelf', async () => {
    renderHome();
    expect(await screen.findByText(/Hi Ada, what do you need\?/)).toBeTruthy();
    expect(await screen.findByText('VPN drops')).toBeTruthy();
    expect(screen.getByText(/INC-1 ·/)).toBeTruthy();
    expect(screen.queryByText('Old solved')).toBeNull();
    expect(screen.getByText('ThinkPad X1')).toBeTruthy();
    expect(screen.getByText(/Covered until/)).toBeTruthy();
    expect(screen.getByLabelText('Progress: Sent')).toBeTruthy();
  });

  it('search placeholder is the short 320px-safe copy (audit #4 round 2)', async () => {
    renderHome();
    await screen.findByText(/Hi Ada/);
    const input = screen.getByLabelText('Describe the problem');
    // 320px width budget (opus.css): the input gets 320 − 2×16px (.op-p-hello
    // padding, --op-p-pad floor) − 2×24px (.op-p-ask padding) − 24px search
    // icon − 14px gap = 202px at the ≤860px 17px font. The previous 26-char
    // copy rendered wider than that and clipped its final letter at 320px
    // (proven by screenshot), so pin the exact short string — any lengthening
    // fails here, unlike a character-count ceiling which let that copy pass.
    expect(input.getAttribute('placeholder')).toBe("What's wrong?");
  });

  it('move notice renders for onboarding and offboarding, null date safe', async () => {
    h.getPortalSummary.mockResolvedValue(
      summary({ onboarding: { event_type: 'OFFBOARDING', start_date: '2027-01-31', tasks: [] } }),
    );
    renderHome();
    expect(await screen.findByText(/Your last day is/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /See what happens with your devices/ }).getAttribute('href')).toBe('/portal/team');
    cleanup();
    h.getPortalSummary.mockResolvedValue(summary({ onboarding: { event_type: 'ONBOARDING', start_date: null, tasks: [] } }));
    renderHome();
    expect(await screen.findByText(/Welcome\. You start on\./)).toBeTruthy();
    expect(document.body.textContent).not.toContain('Invalid Date');
  });

  it('topic chip shows that article; That fixed it is local', async () => {
    renderHome();
    fireEvent.click(await screen.findByRole('button', { name: 'Fix VPN drops' }));
    expect(await screen.findByText('Step one text.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'That fixed it' }));
    expect(await screen.findByText(/Great, no need to contact IT\./)).toBeTruthy();
  });

  it('search uses suggestArticles (top 2) after debounce', async () => {
    h.suggestArticles.mockResolvedValue([
      ...ARTICLES.items,
      { id: 'k3', ticket_type: 'INCIDENT', title: 'Third article', body: 'Third body text.', source_ticket_id: null, created_by: null, updated_by: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
    ]);
    renderHome();
    await screen.findByText(/Hi Ada/);
    fireEvent.change(screen.getByLabelText('Describe the problem'), { target: { value: 'vpn drops' } });
    await waitFor(() => expect(h.suggestArticles).toHaveBeenCalledWith('vpn drops'), { timeout: 3000 });
    await waitFor(() => expect(screen.getByText('Step one text.')).toBeTruthy(), { timeout: 3000 });
    expect(screen.queryByText('Third body text.')).toBeNull();
  });

  it('no-match offers Ask IT with the query as subject; submit creates ticket without requester_id', async () => {
    h.suggestArticles.mockResolvedValue([]);
    renderHome();
    await screen.findByText(/Hi Ada/);
    fireEvent.change(screen.getByLabelText('Describe the problem'), { target: { value: 'frobnicate broken' } });
    expect(await screen.findByText('No article covers that yet', undefined, { timeout: 3000 })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ask IT' }));
    // Dialog opened from the portal carries the portal scope class.
    expect(screen.getByRole('dialog').className).toContain('op-portal');
    // Dialog subject input carries the preset (the search box shares the value).
    expect(await screen.findAllByDisplayValue('frobnicate broken')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Send to IT' }));
    await waitFor(() => expect(h.createPortalTicket).toHaveBeenCalled(), { timeout: 3000 });
    const payload = h.createPortalTicket.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.title).toBe('frobnicate broken');
    expect(payload).not.toHaveProperty('requester_id');
  });

  it('empty states: nothing open, no devices, null cover honest', async () => {
    h.getPortalSummary.mockResolvedValue(
      summary({ devices: [asset({ warranty_expiry: null })], recent_tickets: [], open_requests: 0 }),
    );
    renderHome();
    expect(await screen.findByText('Nothing open. Anything you ask for will show its progress here.')).toBeTruthy();
    expect(screen.getByText('No cover date recorded')).toBeTruthy();
  });
});
