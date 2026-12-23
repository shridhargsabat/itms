import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConsoleTickets from './ConsoleTickets';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

// Select's trigger calls scrollIntoView on open; jsdom lacks it.
window.HTMLElement.prototype.scrollIntoView = vi.fn();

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

const { mockList, mockGet, mockUpdate, mockPatchStatus } = vi.hoisted(() => ({ mockList: vi.fn(), mockGet: vi.fn(), mockUpdate: vi.fn(), mockPatchStatus: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    listTickets: (...a: unknown[]) => mockList(...a),
    getTicket: (...a: unknown[]) => mockGet(...a),
    getTicketComments: () => Promise.resolve([]),
    updateTicket: (...a: unknown[]) => mockUpdate(...a),
    patchTicketStatus: (...a: unknown[]) => mockPatchStatus(...a),
  };
});

function renderTickets(path = '/tickets') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}><ConsoleTickets /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  mockList.mockResolvedValue({ items: [TICKET], total: 1 });
  mockGet.mockResolvedValue(TICKET);
  mockUpdate.mockResolvedValue(TICKET);
  mockPatchStatus.mockResolvedValue(TICKET);
});

describe('ConsoleTickets (mobile)', () => {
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

  it('CLOSED ticket is read-only for edit/comments but status (reopen) stays enabled', async () => {
    mockGet.mockResolvedValue({ ...TICKET, status: 'CLOSED' });
    renderTickets('/tickets?open=t1');
    const titleInput = await screen.findByDisplayValue('Laptop will not boot');
    expect((titleInput as HTMLInputElement).disabled).toBe(true);
    const descInput = screen.getByDisplayValue('Black screen on power on.');
    expect((descInput as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Priority' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByPlaceholderText('Write a comment…') as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Post comment' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/This ticket is closed/)).toBeTruthy();
    // Status control remains live so CLOSED→OPEN reopen is possible.
    expect((screen.getByRole('button', { name: 'Ticket status' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Update status' })).toBeTruthy();
  });

  it('status select offers only allowed transitions from OPEN (no RESOLVED)', async () => {
    renderTickets('/tickets?open=t1');
    await screen.findByText('Black screen on power on.');
    fireEvent.click(screen.getByRole('button', { name: 'Ticket status' }));
    const options = await screen.findAllByRole('option');
    const labels = options.map((o) => o.textContent ?? '');
    expect(labels).toContain('IN PROGRESS');
    expect(labels).toContain('CLOSED');
    expect(labels.some((l) => l.includes('RESOLVED'))).toBe(false);
  });

  it('choosing a status and saving calls patchTicketStatus with the new status', async () => {
    renderTickets('/tickets?open=t1');
    await screen.findByText('Black screen on power on.');
    fireEvent.click(screen.getByRole('button', { name: 'Ticket status' }));
    fireEvent.click(await screen.findByRole('option', { name: 'IN PROGRESS' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));
    await waitFor(() => expect(mockPatchStatus.mock.calls.some((c) => c[1] === 'IN_PROGRESS')).toBe(true));
  });

  it('failed edit save renders an inline role=alert above the forms', async () => {
    mockUpdate.mockRejectedValue(new Error('save-boom'));
    renderTickets('/tickets?open=t1');
    await screen.findByText('Black screen on power on.');
    const saveBtn = screen.getByRole('button', { name: 'Save changes' });
    fireEvent.submit(saveBtn.closest('form') as HTMLElement);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('save-boom');
  });

  it('shows "showing X of N" and Load more grows the limit when total exceeds the page', async () => {
    mockList.mockResolvedValue({ items: [TICKET], total: 75 });
    renderTickets();
    expect(await screen.findByText('Showing 1 of 75 tickets')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => {
      expect(mockList.mock.calls.some((c) => (c[0] as { limit?: number }).limit === 100)).toBe(true);
    });
  });
});
