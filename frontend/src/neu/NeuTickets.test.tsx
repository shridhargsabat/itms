import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NeuTickets from './NeuTickets';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

// Select's trigger calls scrollIntoView on open; jsdom lacks it.
window.HTMLElement.prototype.scrollIntoView = vi.fn();

// Toggleable matchMedia: mobile branch (≤640px) by default, desktop tests flip it.
let isMobileBranch = true;
window.matchMedia = ((query: string): MediaQueryList => ({
  matches: query.includes('max-width') ? isMobileBranch : query.includes('prefers-reduced-motion'),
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

const { mockList, mockGet, mockUpdate, mockPatchStatus, mockCreate, mockExport } = vi.hoisted(() => ({ mockList: vi.fn(), mockGet: vi.fn(), mockUpdate: vi.fn(), mockPatchStatus: vi.fn(), mockCreate: vi.fn(), mockExport: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    listTickets: (...a: unknown[]) => mockList(...a),
    getTicket: (...a: unknown[]) => mockGet(...a),
    getTicketComments: () => Promise.resolve([]),
    updateTicket: (...a: unknown[]) => mockUpdate(...a),
    patchTicketStatus: (...a: unknown[]) => mockPatchStatus(...a),
    createTicket: (...a: unknown[]) => mockCreate(...a),
    exportTicketsCsv: (...a: unknown[]) => mockExport(...a),
    listUsers: () => Promise.resolve({ items: [], total: 0 }),
    listAssets: () => Promise.resolve({ items: [], total: 0 }),
    listTemplates: () => Promise.resolve([]),
    suggestArticles: () => Promise.resolve([]),
  };
});

function renderTickets(path = '/tickets') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}><NeuTickets /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  isMobileBranch = true;
  mockList.mockResolvedValue({ items: [TICKET], total: 1 });
  mockCreate.mockResolvedValue(TICKET);
  mockExport.mockResolvedValue(undefined);
  localStorage.removeItem('itms_user');
  localStorage.removeItem('itms-ticket-recent-searches');
  mockGet.mockResolvedValue(TICKET);
  mockUpdate.mockResolvedValue(TICKET);
  mockPatchStatus.mockResolvedValue(TICKET);
});

describe('NeuTickets (mobile cards ≤640px)', () => {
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

  it('shows error + Retry when the list fails', async () => {
    mockList.mockRejectedValue(new Error('boom-list'));
    renderTickets();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('boom-list');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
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

describe('NeuTickets (desktop table)', () => {
  beforeEach(() => { isMobileBranch = false; });

  it('renders a neu table with scoped headers and an Open button per row', async () => {
    const { container } = renderTickets();
    expect(await screen.findByText('INC-0001')).toBeTruthy();
    expect(screen.getByText('Laptop will not boot')).toBeTruthy();
    const ths = container.querySelectorAll('thead th');
    expect(ths.length).toBeGreaterThan(0);
    ths.forEach((th) => expect(th.getAttribute('scope')).toBe('col'));
    expect(screen.getByRole('button', { name: 'Open INC-0001' })).toBeTruthy();
  });

  it('keydown on the inner Open button does not trigger the row handler (inner-button guard)', async () => {
    renderTickets();
    const openBtn = await screen.findByRole('button', { name: 'Open INC-0001' });
    fireEvent.keyDown(openBtn, { key: 'Enter' });
    // Guard returns early: no detail navigation from the inner button keydown.
    expect(screen.queryByDisplayValue('Laptop will not boot')).toBeNull();
    fireEvent.click(openBtn);
    expect(await screen.findByDisplayValue('Laptop will not boot')).toBeTruthy();
  });

  it('Enter on the focused row opens the detail', async () => {
    renderTickets();
    const row = (await screen.findByText('Laptop will not boot')).closest('tr') as HTMLElement;
    expect(row.tabIndex).toBe(0);
    row.focus();
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(await screen.findByDisplayValue('Laptop will not boot')).toBeTruthy();
  });

  it('honours ?priority=HIGH as a server query param (deep link from Dashboard)', async () => {
    renderTickets('/tickets?priority=HIGH');
    await screen.findByText('INC-0001');
    expect(mockList.mock.calls.some((c) => (c[0] as { priority?: string }).priority === 'HIGH')).toBe(true);
    expect(screen.getByText(/HIGH priority/)).toBeTruthy();
  });
});

describe('Neu tickets LIST parity (T1-T4)', () => {
  it('New Ticket opens the shared form, submits via createTicket, and opens the created ticket detail', async () => {
    mockCreate.mockResolvedValue({ ...TICKET, id: 't-new' });
    renderTickets();
    fireEvent.click(await screen.findByRole('button', { name: /New Ticket/ }));
    expect(await screen.findByRole('dialog', { name: 'New Ticket' })).toBeTruthy();
    fireEvent.change(await screen.findByLabelText(/Title/), { target: { value: 'Brand new issue' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Ticket' }));
    await waitFor(() => expect(mockCreate.mock.calls.length).toBeGreaterThan(0));
    expect((mockCreate.mock.calls[0][0] as { title?: string }).title).toBe('Brand new issue');
    // Modal closes onto the created ticket's detail (All tickets back button).
    expect(await screen.findByRole('button', { name: /All tickets/ })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'New Ticket' })).toBeNull();
  });

  it('empty-state New Ticket CTA opens the create modal', async () => {
    mockList.mockResolvedValue({ items: [], total: 0 });
    renderTickets();
    expect(await screen.findByText('No tickets found')).toBeTruthy();
    const ctas = screen.getAllByRole('button', { name: /New Ticket/ });
    fireEvent.click(ctas[ctas.length - 1]);
    expect(await screen.findByRole('button', { name: 'Create Ticket' })).toBeTruthy();
  });

  it('priority picker, type filter and Overdue toggle drive server params', async () => {
    renderTickets();
    await screen.findByText('INC-0001');
    fireEvent.click(screen.getByRole('button', { name: 'Filter tickets by priority' }));
    fireEvent.click(await screen.findByRole('option', { name: 'HIGH' }));
    await waitFor(() => expect(mockList.mock.calls.some((c) => (c[0] as { priority?: string }).priority === 'HIGH')).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Filter tickets by type' }));
    fireEvent.click(await screen.findByRole('option', { name: 'SERVICE REQUEST' }));
    await waitFor(() => expect(mockList.mock.calls.some((c) => (c[0] as { type?: string }).type === 'SERVICE_REQUEST')).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Show overdue only' }));
    await waitFor(() => expect(mockList.mock.calls.some((c) => (c[0] as { overdue?: boolean }).overdue === true)).toBe(true));
    expect(await screen.findByText(/filters? active/)).toBeTruthy();
  });

  it('Clear all drops priority/overdue params', async () => {
    renderTickets('/tickets?priority=HIGH&overdue=true');
    await screen.findByText('INC-0001');
    expect(mockList.mock.calls.some((c) => (c[0] as { priority?: string }).priority === 'HIGH')).toBe(true);
    expect(await screen.findByText('2 filters active')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    await waitFor(() => expect(mockList.mock.calls.some((c) => (c[0] as { priority?: string }).priority === undefined && (c[0] as { overdue?: boolean }).overdue === undefined)).toBe(true));
  });

  it('Table/Kanban toggle renders the board with the 200 cap and kanban sort writes sort/order', async () => {
    renderTickets();
    await screen.findByText('INC-0001');
    fireEvent.click(screen.getByRole('button', { name: /Kanban/ }));
    await waitFor(() => expect(mockList.mock.calls.some((c) => (c[0] as { limit?: number }).limit === 200)).toBe(true));
    expect(await screen.findByText('Laptop will not boot')).toBeTruthy();
    expect(screen.getByLabelText('Kanban board')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sort kanban tickets' }));
    fireEvent.click(await screen.findByRole('option', { name: 'SLA due ↑' }));
    await waitFor(() => expect(mockList.mock.calls.some((c) => (c[0] as { sort?: string }).sort === 'sla_due_at' && (c[0] as { order?: string }).order === 'asc')).toBe(true));
  });

  it('Export calls exportTicketsCsv for staff and is hidden for EMPLOYEE (New Ticket stays)', async () => {
    renderTickets();
    await screen.findByText('INC-0001');
    fireEvent.click(screen.getByRole('button', { name: /Export/ }));
    await waitFor(() => expect(mockExport.mock.calls.length).toBeGreaterThan(0));
    cleanup();
    localStorage.setItem('itms_user', JSON.stringify({ id: 'e1', name: 'Emp', role: 'EMPLOYEE' }));
    renderTickets();
    await screen.findByText('INC-0001');
    expect(screen.queryByRole('button', { name: /Export/ })).toBeNull();
    expect(screen.getByRole('button', { name: /New Ticket/ })).toBeTruthy();
  });

  it('recent-search chip reapplies the stored search term', async () => {
    localStorage.setItem('itms-ticket-recent-searches', JSON.stringify(['laptop boot']));
    renderTickets();
    fireEvent.click(await screen.findByRole('button', { name: 'laptop boot' }));
    await waitFor(() => expect(mockList.mock.calls.some((c) => (c[0] as { search?: string }).search === 'laptop boot')).toBe(true));
  });
});

describe('NeuTickets LIST parity extras (sortable headers)', () => {
  beforeEach(() => { isMobileBranch = false; });

  it('desktop header sort buttons write ?sort=&order= server params', async () => {
    renderTickets();
    await screen.findByText('INC-0001');
    fireEvent.click(screen.getByRole('button', { name: 'Sort by SLA' }));
    await waitFor(() => expect(mockList.mock.calls.some((c) => (c[0] as { sort?: string }).sort === 'sla_due_at' && (c[0] as { order?: string }).order === 'asc')).toBe(true));
    fireEvent.click(await screen.findByRole('button', { name: 'Sort by SLA' }));
    await waitFor(() => expect(mockList.mock.calls.some((c) => (c[0] as { sort?: string }).sort === 'sla_due_at' && (c[0] as { order?: string }).order === 'desc')).toBe(true));
  });
});
