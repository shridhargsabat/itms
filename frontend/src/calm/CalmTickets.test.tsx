import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CalmTickets from './CalmTickets';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

// Force the mobile branch (≤640px) regardless of jsdom's default matchMedia.
window.matchMedia = ((query: string): MediaQueryList => ({
  matches: query.includes('max-width'),
  media: query, onchange: null,
  addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const TICKET = {
  id: 't1', ticket_number: 'INC-0001', title: 'Laptop will not boot', description: 'Black screen on power on.',
  ticket_type: 'INCIDENT', priority: 'HIGH', status: 'OPEN', sla_due_at: '2999-01-01T00:00:00Z',
  sla_escalated_at: null, requester_id: 'u9', requester_name: 'Ravi', assignee_id: null, assignee_name: null,
  asset_id: null, asset_tag: null, asset_name: null,
  created_at: '2026-12-23T09:00:00Z', updated_at: '2026-12-23T09:00:00Z',
};

const { mockList, mockGet } = vi.hoisted(() => ({ mockList: vi.fn(), mockGet: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    listTickets: (...a: unknown[]) => mockList(...a),
    getTicket: (...a: unknown[]) => mockGet(...a),
    getTicketComments: () => Promise.resolve([]),
  };
});

function renderTickets() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter><CalmTickets /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  mockList.mockResolvedValue({ items: [TICKET], total: 1 });
  mockGet.mockResolvedValue(TICKET);
});

describe('CalmTickets (mobile)', () => {
  it('renders ticket cards with INC tag and priority pill', async () => {
    renderTickets();
    expect(await screen.findByText('INC-0001')).toBeTruthy();
    expect(screen.getByText('Laptop will not boot')).toBeTruthy();
    expect(screen.getByText('HIGH')).toBeTruthy();
    expect(screen.getByRole('button', { pressed: true, name: 'All' })).toBeTruthy();
  });

  it('tapping a card opens the detail with comments + status controls', async () => {
    renderTickets();
    fireEvent.click(await screen.findByText('Laptop will not boot'));
    expect(await screen.findByText('Black screen on power on.')).toBeTruthy();
    expect(screen.getByText('Ravi')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Update status' })).toBeTruthy();
    expect(screen.getByText('No comments yet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /All tickets/ })).toBeTruthy();
  });

  it('shows the empty state when the list is empty', async () => {
    mockList.mockResolvedValue({ items: [], total: 0 });
    renderTickets();
    expect(await screen.findByText('No tickets found')).toBeTruthy();
  });
});
