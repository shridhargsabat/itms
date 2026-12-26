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

const { mockList, mockGet, mockUpdate, mockPatchStatus, mockTimeline, mockUsers, mockAssets, mockSlaPolicy, mockRoles, mockCanned, mockUpload, mockDownload, mockDelAtt, mockDelComment, mockPostComment, mockConvert, mockCreate, mockExport } = vi.hoisted(() => ({
  mockList: vi.fn(), mockGet: vi.fn(), mockUpdate: vi.fn(), mockPatchStatus: vi.fn(),
  mockTimeline: vi.fn(),
  mockUsers: vi.fn(),
  mockAssets: vi.fn(),
  mockSlaPolicy: vi.fn(),
  mockRoles: vi.fn(),
  mockCanned: vi.fn(),
  mockUpload: vi.fn(),
  mockDownload: vi.fn(),
  mockDelAtt: vi.fn(),
  mockDelComment: vi.fn(),
  mockPostComment: vi.fn(),
  mockConvert: vi.fn(),
  mockCreate: vi.fn(),
  mockExport: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    listTickets: (...a: unknown[]) => mockList(...a),
    getTicket: (...a: unknown[]) => mockGet(...a),
    getTicketComments: () => Promise.resolve([]),
    getTicketTimeline: (...a: unknown[]) => mockTimeline(...a),
    listUsers: (...a: unknown[]) => mockUsers(...a),
    listAssets: (...a: unknown[]) => mockAssets(...a),
    getSlaPolicy: (...a: unknown[]) => mockSlaPolicy(...a),
    getRoles: (...a: unknown[]) => mockRoles(...a),
    listCanned: (...a: unknown[]) => mockCanned(...a),
    uploadTicketAttachment: (...a: unknown[]) => mockUpload(...a),
    downloadTicketAttachment: (...a: unknown[]) => mockDownload(...a),
    deleteTicketAttachment: (...a: unknown[]) => mockDelAtt(...a),
    deleteTicketComment: (...a: unknown[]) => mockDelComment(...a),
    createTicketComment: (...a: unknown[]) => mockPostComment(...a),
    convertTicketToArticle: (...a: unknown[]) => mockConvert(...a),
    updateTicket: (...a: unknown[]) => mockUpdate(...a),
    patchTicketStatus: (...a: unknown[]) => mockPatchStatus(...a),
    createTicket: (...a: unknown[]) => mockCreate(...a),
    exportTicketsCsv: (...a: unknown[]) => mockExport(...a),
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
  mockTimeline.mockResolvedValue({ comments: [], changes: [], attachments: [] });
  mockUsers.mockResolvedValue({ items: [{ id: 'u3', name: 'Meera Agent', email: 'meera@itms.local', role: 'AGENT', department: 'IT', active: true }, { id: 'u2', name: 'Budi', email: 'budi@itms.local', role: 'AGENT', department: 'IT', active: true }], total: 2 });
  mockAssets.mockResolvedValue({ items: [{ id: 'a1', asset_tag: 'AST-1', name: 'Dell Laptop' }], total: 1 });
  mockSlaPolicy.mockResolvedValue({ HIGH: { hours: 8, label: 'High' } });
  mockRoles.mockResolvedValue([]);
  mockCanned.mockResolvedValue([]);
  mockUpload.mockResolvedValue({});
  mockDownload.mockResolvedValue(new Blob(['x']));
  mockDelAtt.mockResolvedValue(undefined);
  mockDelComment.mockResolvedValue(undefined);
  mockPostComment.mockResolvedValue({});
  mockConvert.mockResolvedValue({ id: 'kb1' });
  localStorage.removeItem('itms_user');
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

describe('NeuTickets detail parity (T5-T10)', () => {
  const seedUser = (role: string, id = 'u2') => {
    localStorage.setItem('itms_user', JSON.stringify({ id, email: 'budi@itms.local', name: 'Budi', role, department: 'IT' }));
  };
  const COMMENT = { id: 'cm1', author_id: 'u2', author_name: 'Budi', body: 'first timeline comment', created_at: '2026-12-23T10:00:00Z' };
  const CHANGE = { kind: 'change', actor: 'System', action: 'TICKET_STATUS', at: '2026-12-23T11:00:00Z', details: { from: 'OPEN', to: 'IN_PROGRESS' } };
  const ATT = { id: 'att1', ticket_id: 't1', uploader_id: 'u2', uploader_name: 'Budi', file_name: 'notes.txt', content_type: 'text/plain', size_bytes: 12, storage_key: 'k', created_at: '2026-12-23T12:00:00Z' };

  it('EMPLOYEE sees the composer but no Change status / Edit / Assign / canned controls (T9)', async () => {
    seedUser('EMPLOYEE', 'u9');
    mockCanned.mockResolvedValue([{ id: 'c1', title: 'Greeting', body: 'Canned hello body', created_by: null, created_at: '2026-12-23T09:00:00Z' }]);
    renderTickets('/tickets?open=t1');
    expect(await screen.findByText('Black screen on power on.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Update status' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ticket status' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ticket assignee' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ticket linked asset' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Canned response/ })).toBeNull();
    const composer = screen.getByPlaceholderText('Write a comment…') as HTMLTextAreaElement;
    expect(composer.disabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Post comment' })).toBeTruthy();
    expect(mockPatchStatus.mock.calls.length).toBe(0);
  });

  it('staff see Change status, Edit, assign/asset pickers and the SLA policy panel (T5/T9/T10)', async () => {
    seedUser('AGENT');
    renderTickets('/tickets?open=t1');
    expect(await screen.findByText('Black screen on power on.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Update status' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ticket assignee' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ticket linked asset' })).toBeTruthy();
    expect(screen.getByText(/SLA · 8h policy/)).toBeTruthy();
    expect(screen.getByTestId('ticket-sla-bar')).toBeTruthy();
  });

  it('renders the merged timeline: comments, change events and attachments (T6)', async () => {
    seedUser('AGENT');
    mockTimeline.mockResolvedValue({ comments: [COMMENT], changes: [CHANGE], attachments: [ATT] });
    renderTickets('/tickets?open=t1');
    expect(await screen.findByText('first timeline comment')).toBeTruthy();
    expect(screen.getByText(/changed status/)).toBeTruthy();
    expect(screen.getByText(/IN PROGRESS/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download notes.txt' })).toBeTruthy();
  });

  it('assigning a user and linking an asset PATCHes assignee_id / asset_id (T5)', async () => {
    seedUser('AGENT');
    renderTickets('/tickets?open=t1');
    await screen.findByText('Black screen on power on.');
    fireEvent.click(screen.getByRole('button', { name: 'Ticket assignee' }));
    fireEvent.click(await screen.findByRole('option', { name: /Meera Agent/ }));
    await waitFor(() => expect(mockUpdate.mock.calls.some((c) => (c[1] as { assignee_id?: string }).assignee_id === 'u3')).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Ticket linked asset' }));
    fireEvent.click(await screen.findByRole('option', { name: /AST-1/ }));
    await waitFor(() => expect(mockUpdate.mock.calls.some((c) => (c[1] as { asset_id?: string }).asset_id === 'a1')).toBe(true));
  });

  it('editing the type and saving PATCHes ticket_type (T5)', async () => {
    seedUser('AGENT');
    renderTickets('/tickets?open=t1');
    await screen.findByText('Black screen on power on.');
    fireEvent.click(screen.getByRole('button', { name: 'Ticket type' }));
    fireEvent.click(await screen.findByRole('option', { name: 'CHANGE' }));
    fireEvent.submit(screen.getByRole('button', { name: 'Save changes' }).closest('form') as HTMLElement);
    await waitFor(() => expect(mockUpdate.mock.calls.some((c) => (c[1] as { ticket_type?: string }).ticket_type === 'CHANGE')).toBe(true));
  });

  it('canned picker inserts the canned body into the composer (T8)', async () => {
    seedUser('AGENT');
    mockCanned.mockResolvedValue([{ id: 'c1', title: 'Greeting', body: 'Canned hello body', created_by: null, created_at: '2026-12-23T09:00:00Z' }]);
    renderTickets('/tickets?open=t1');
    await screen.findByText('Black screen on power on.');
    fireEvent.click(await screen.findByRole('button', { name: /Canned response/ }));
    fireEvent.click(await screen.findByRole('option', { name: /Greeting/ }));
    expect((screen.getByPlaceholderText('Write a comment…') as HTMLTextAreaElement).value).toContain('Canned hello body');
  });

  it('attachment upload calls the API; an oversize file is rejected before upload (T7)', async () => {
    seedUser('AGENT');
    const { container } = renderTickets('/tickets?open=t1');
    await screen.findByText('Black screen on power on.');
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const big = new File(['x'], 'big.pdf', { type: 'application/pdf' });
    Object.defineProperty(big, 'size', { value: 11 * 1024 * 1024 });
    fireEvent.change(input, { target: { files: [big] } });
    expect(await screen.findByText(/10 MB limit/)).toBeTruthy();
    expect(mockUpload.mock.calls.length).toBe(0);
    const ok = new File(['hello'], 'ok.txt', { type: 'text/plain' });
    fireEvent.change(input, { target: { files: [ok] } });
    await waitFor(() => expect(mockUpload.mock.calls.length).toBe(1));
  });

  it('attachment download calls the API and delete requires inline confirm (T7)', async () => {
    seedUser('AGENT');
    mockTimeline.mockResolvedValue({ comments: [], changes: [], attachments: [ATT] });
    URL.createObjectURL = vi.fn(() => 'blob:mock-url');
    URL.revokeObjectURL = vi.fn();
    renderTickets('/tickets?open=t1');
    fireEvent.click(await screen.findByRole('button', { name: 'Download notes.txt' }));
    await waitFor(() => expect(mockDownload.mock.calls.some((c) => c[0] === 'att1')).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Delete attachment notes.txt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mockDelAtt.mock.calls.some((c) => c[1] === 'att1')).toBe(true));
  });

  it('deleting an own comment requires inline confirm then calls the API (T6)', async () => {
    seedUser('AGENT');
    mockTimeline.mockResolvedValue({ comments: [COMMENT], changes: [], attachments: [] });
    renderTickets('/tickets?open=t1');
    fireEvent.click(await screen.findByRole('button', { name: 'Delete comment' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mockDelComment.mock.calls.some((c) => c[1] === 'cm1')).toBe(true));
  });

  it('EMPLOYEE still sees the closed-ticket note on a CLOSED ticket (gate round-2 minor 2)', async () => {
    seedUser('EMPLOYEE', 'u9');
    mockGet.mockResolvedValue({ ...TICKET, status: 'CLOSED' });
    renderTickets('/tickets?open=t1');
    expect(await screen.findByText(/This ticket is closed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Update status' })).toBeNull();
  });

  it('convert-to-KB opens the confirm and calls the API for RESOLVED tickets (T10)', async () => {
    seedUser('AGENT');
    mockGet.mockResolvedValue({ ...TICKET, status: 'RESOLVED' });
    renderTickets('/tickets?open=t1');
    fireEvent.click(await screen.findByRole('button', { name: 'Convert to KB article' }));
    expect(await screen.findByRole('alertdialog', { name: 'Convert to KB article' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Convert' }));
    await waitFor(() => expect(mockConvert.mock.calls.length).toBeGreaterThan(0));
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
