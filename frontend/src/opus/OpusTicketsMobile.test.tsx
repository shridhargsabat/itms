import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusTickets from './OpusTickets';
import { setMotionMode } from '@/motion/testing';
import { listTickets } from '@/api/client';
import type { Ticket } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
  setMotionMode('off');
});

// jsdom lacks Element.scrollIntoView (Select calls it on open).
window.HTMLElement.prototype.scrollIntoView = vi.fn();

// Force the ≤640px branch (mobile cards + Filters drawer) in every test here;
// the desktop table branch stays covered by OpusTickets.test.tsx.
window.matchMedia = ((query: string): MediaQueryList => ({
  matches: query.includes('max-width'),
  media: query, onchange: null,
  addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const { mockListTickets, mockGetTicket, mockTimeline, mockSlaPolicy } = vi.hoisted(() => ({
  mockListTickets: vi.fn(),
  mockGetTicket: vi.fn(),
  mockTimeline: vi.fn(),
  mockSlaPolicy: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    listTickets: (...a: unknown[]) => mockListTickets(...a),
    getTicket: (...a: unknown[]) => mockGetTicket(...a),
    getTicketTimeline: (...a: unknown[]) => mockTimeline(...a),
    getSlaPolicy: (...a: unknown[]) => mockSlaPolicy(...a),
    exportTicketsCsv: vi.fn().mockResolvedValue(undefined),
    createTicketComment: vi.fn().mockResolvedValue({}),
    patchTicketStatus: vi.fn(),
    updateTicket: vi.fn(),
    listUsers: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    listAssets: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    listCanned: vi.fn().mockResolvedValue([]),
    createTicket: vi.fn().mockResolvedValue({ id: 't-new' }),
    listTemplates: vi.fn().mockResolvedValue([]),
    suggestArticles: vi.fn().mockResolvedValue([]),
    convertTicketToArticle: vi.fn(),
    deleteTicketComment: vi.fn(),
    deleteTicketAttachment: vi.fn(),
    uploadTicketAttachment: vi.fn(),
    downloadTicketAttachment: vi.fn(),
  };
});

function ticket(over: Partial<Ticket> & Pick<Ticket, 'id' | 'ticket_number' | 'title'>): Ticket {
  return {
    description: 'Details',
    ticket_type: 'INCIDENT',
    priority: 'MEDIUM',
    status: 'OPEN',
    sla_due_at: null,
    sla_escalated_at: null,
    requester_id: 'u-req',
    requester_name: 'Rita Requester',
    assignee_id: null,
    assignee_name: null,
    asset_id: null,
    asset_tag: null,
    asset_name: null,
    created_at: '2026-12-20T10:00:00Z',
    updated_at: '2026-12-24T10:00:00Z',
    ...over,
  };
}

const T1 = ticket({
  id: 't1',
  ticket_number: 'INC-1001',
  title: 'Printer on fire',
  priority: 'HIGH',
  status: 'OPEN',
  sla_due_at: new Date(Date.now() + 2 * 3_600_000).toISOString(),
});
const T2 = ticket({ id: 't2', ticket_number: 'INC-1002', title: 'VPN drops constantly', priority: 'MEDIUM', status: 'IN_PROGRESS' });

type ListParams = Parameters<typeof listTickets>[0];

beforeEach(() => {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u-self', email: 't@itms.local', name: 'T User', role: 'ADMIN', department: 'IT' }),
  );
  mockListTickets.mockImplementation(async (params?: ListParams) => {
    if (params?.limit === 1) return { items: [], total: 2 };
    let items = [T1, T2];
    if (params?.status) items = items.filter((t) => t.status === params.status);
    if (params?.priority) items = items.filter((t) => t.priority === params.priority);
    const limit = params?.limit ?? items.length;
    const offset = params?.offset ?? 0;
    return { items: items.slice(offset, offset + limit), total: items.length };
  });
  mockGetTicket.mockImplementation(async (id: string) => [T1, T2].find((t) => t.id === id) ?? Promise.reject(new Error('not found')));
  mockTimeline.mockResolvedValue({ comments: [], changes: [], attachments: [] });
  mockSlaPolicy.mockResolvedValue({ HIGH: { hours: 8, label: '8h' }, MEDIUM: { hours: 24, label: '24h' } });
});

function renderTickets(path = '/tickets') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <OpusTickets />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const listCall = (pred: (p: ListParams) => boolean) =>
  vi.mocked(mockListTickets).mock.calls.map((c) => c[0] as ListParams).find(pred);

describe('OpusTickets mobile list (≤640px)', () => {
  it('renders ticket cards with id, title, status, priority and SLA — and no table', async () => {
    renderTickets();
    const card = await screen.findByRole('button', { name: 'INC-1001: Printer on fire' });
    expect(within(card).getByText('INC-1001')).toBeInTheDocument();
    expect(within(card).getByText('Printer on fire')).toBeInTheDocument();
    // Status + priority badges and the SLA chip are inside the first card.
    // (Sentence case per the unified badge, audit #9 — raw code "OPEN" renders "Open".)
    expect(within(card).getByText('Open')).toBeInTheDocument();
    expect(within(card).getByText('High')).toBeInTheDocument();
    expect(within(card).getByText(/SLA 1h \d+m/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'INC-1002: VPN drops constantly' })).toBeInTheDocument();
    // The dense desktop table is not rendered on mobile.
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('collapses priority/type filters behind one Filters button (drawer) — status/overdue live only on the Show tabs (audit #18)', async () => {
    renderTickets();
    await screen.findByRole('button', { name: 'INC-1001: Printer on fire' });
    // No inline filter selects in the mobile toolbar.
    expect(screen.queryByRole('button', { name: 'Filter tickets by status' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Filter tickets by priority' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^Filters$/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Filters' });
    // The drawer must not reintroduce the duplicate status/overdue controls.
    expect(within(drawer).queryByRole('button', { name: 'Filter tickets by status' })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: 'Show overdue only' })).toBeNull();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Filter tickets by priority' }));
    fireEvent.click(await screen.findByRole('option', { name: 'High' }));

    await waitFor(() =>
      expect(listCall((p) => p?.priority === 'HIGH' && p?.limit === 20)).toBeTruthy(),
    );
    // Active count surfaces on the Filters button itself.
    expect(await screen.findByRole('button', { name: /Filters \(1\)/ })).toBeInTheDocument();
  });

  it('C6: mobile cards take the shared stagger in full mode', async () => {
    setMotionMode('full');
    renderTickets();
    const card = await screen.findByRole('button', { name: 'INC-1001: Printer on fire' });
    expect(card.closest('li')).toHaveAttribute('data-mo-item');
    const second = screen.getByRole('button', { name: 'INC-1002: VPN drops constantly' });
    expect(second.closest('li')).toHaveAttribute('data-mo-item');
    expect((card.closest('li') as HTMLElement).style.getPropertyValue('--mo-i')).toBe('0');
  });

  it('keeps the Show tabs on mobile', async () => {
    renderTickets();
    await screen.findByRole('button', { name: 'INC-1001: Printer on fire' });
    const shows = screen.getByRole('group', { name: 'Show' });
    expect(within(shows).getByRole('button', { name: /All/ })).toBeInTheDocument();
    expect(within(shows).getByRole('button', { name: /Open/ })).toBeInTheDocument();
    expect(within(shows).getByRole('button', { name: /In progress/ })).toBeInTheDocument();
  });
});
