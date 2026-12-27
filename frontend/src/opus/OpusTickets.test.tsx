import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusTickets from './OpusTickets';
import {
  createTicketComment,
  exportTicketsCsv,
  getSlaPolicy,
  getTicket,
  getTicketTimeline,
  listAssets,
  listCanned,
  listTickets,
  listUsers,
  patchTicketStatus,
  updateTicket,
} from '@/api/client';
import type { Ticket } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
});

// jsdom lacks Element.scrollIntoView (Select calls it on open).
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const {
  mockListTickets,
  mockGetTicket,
  mockTimeline,
  mockPatchStatus,
  mockUpdateTicket,
  mockCreateComment,
  mockListUsers,
  mockListAssets,
  mockListCanned,
  mockSlaPolicy,
  mockExport,
  mockAiAssist,
} = vi.hoisted(() => ({
  mockListTickets: vi.fn(),
  mockGetTicket: vi.fn(),
  mockTimeline: vi.fn(),
  mockPatchStatus: vi.fn(),
  mockUpdateTicket: vi.fn(),
  mockCreateComment: vi.fn(),
  mockListUsers: vi.fn(),
  mockListAssets: vi.fn(),
  mockListCanned: vi.fn(),
  mockSlaPolicy: vi.fn(),
  mockExport: vi.fn(),
  mockAiAssist: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    listTickets: (...a: unknown[]) => mockListTickets(...a),
    getTicket: (...a: unknown[]) => mockGetTicket(...a),
    getTicketTimeline: (...a: unknown[]) => mockTimeline(...a),
    patchTicketStatus: (...a: unknown[]) => mockPatchStatus(...a),
    updateTicket: (...a: unknown[]) => mockUpdateTicket(...a),
    createTicketComment: (...a: unknown[]) => mockCreateComment(...a),
    listUsers: (...a: unknown[]) => mockListUsers(...a),
    listAssets: (...a: unknown[]) => mockListAssets(...a),
    listCanned: (...a: unknown[]) => mockListCanned(...a),
    getSlaPolicy: (...a: unknown[]) => mockSlaPolicy(...a),
    exportTicketsCsv: (...a: unknown[]) => mockExport(...a),
    createTicket: vi.fn().mockResolvedValue({ id: 't-new' }),
    listTemplates: vi.fn().mockResolvedValue([]),
    suggestArticles: vi.fn().mockResolvedValue([]),
    convertTicketToArticle: vi.fn(),
    deleteTicketComment: vi.fn(),
    deleteTicketAttachment: vi.fn(),
    uploadTicketAttachment: vi.fn(),
    downloadTicketAttachment: vi.fn(),
    aiTextAssist: (...a: unknown[]) => mockAiAssist(...a),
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
const T2 = ticket({
  id: 't2',
  ticket_number: 'INC-1002',
  title: 'VPN drops constantly',
  priority: 'MEDIUM',
  status: 'IN_PROGRESS',
  assignee_id: 'agent-1',
  assignee_name: 'Ada Agent',
});
const T3 = ticket({
  id: 't3',
  ticket_number: 'INC-1003',
  title: 'Old laptop replaced',
  priority: 'LOW',
  status: 'RESOLVED',
});
const ALL = [T1, T2, T3];

function setUser(role = 'ADMIN', id = 'u-self') {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id, email: 't@itms.local', name: 'T User', role, department: 'IT' }),
  );
}

type ListParams = Parameters<typeof listTickets>[0];
function installListMock(fixtures: Ticket[] = ALL) {
  mockListTickets.mockImplementation(async (params?: ListParams) => {
    // limit=1 calls are the Show-count probes.
    if (params?.limit === 1) return { items: [], total: fixtures.length };
    let items = fixtures;
    if (params?.status) items = items.filter((t) => t.status === params.status);
    if (params?.overdue) items = items.filter((t) => t.sla_due_at && new Date(t.sla_due_at).getTime() < Date.now());
    const limit = params?.limit ?? fixtures.length;
    const offset = params?.offset ?? 0;
    return { items: items.slice(offset, offset + limit), total: items.length };
  });
}

beforeEach(() => {
  setUser('ADMIN');
  installListMock();
  mockGetTicket.mockImplementation(async (id: string) => {
    const found = ALL.find((t) => t.id === id);
    if (!found) throw new Error('not found');
    return found;
  });
  mockTimeline.mockResolvedValue({
    comments: [
      {
        id: 'c1',
        ticket_id: 't1',
        author_id: 'u-req',
        body: 'Smoke everywhere',
        mentions: [],
        created_at: '2026-12-21T10:00:00Z',
        author_name: 'Rita Requester',
      },
    ],
    changes: [],
    attachments: [],
  });
  mockPatchStatus.mockResolvedValue({ ...T1, status: 'IN_PROGRESS' });
  mockUpdateTicket.mockResolvedValue(T1);
  mockCreateComment.mockResolvedValue({});
  mockListUsers.mockResolvedValue({
    items: [
      { id: 'agent-1', email: 'a@itms.local', name: 'Ada Agent', role: 'AGENT', department: 'IT', active: true, created_at: '2026-01-01T00:00:00Z' },
    ],
    total: 1,
  });
  mockListAssets.mockResolvedValue({ items: [], total: 0 });
  mockListCanned.mockResolvedValue([{ id: 'can1', title: 'Greeting', body: 'Hello, looking into it.' }]);
  mockSlaPolicy.mockResolvedValue({
    URGENT: { hours: 4, label: '4h' },
    HIGH: { hours: 8, label: '8h' },
    MEDIUM: { hours: 24, label: '24h' },
    LOW: { hours: 72, label: '72h' },
  });
  mockExport.mockResolvedValue(undefined);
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

describe('OpusTickets list view', () => {
  it('renders the dense list and fetches page 1 with an explicit limit/offset', async () => {
    renderTickets();
    expect(await screen.findByText('Printer on fire')).toBeInTheDocument();
    expect(screen.getByText('VPN drops constantly')).toBeInTheDocument();
    // Server params: first listTickets call of the main query (TanStack v5
    // calls queryFn with one arg; mutations get a second context arg).
    expect(listCall((p) => p?.limit === 20)).toEqual(expect.objectContaining({ limit: 20, offset: 0 }));
    // Audit #23: the shared pager (with its Showing summary) is hidden on
    // a single page — 3 tickets fit one page of 20.
    expect(screen.queryByText(/Showing 1–3 of 3 tickets/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();
    // Show-count probes are server-driven limit=1 calls (never client-filtered).
    expect(listCall((p) => p?.limit === 1 && p?.status === 'OPEN')).toEqual(
      expect.objectContaining({ limit: 1, status: 'OPEN' }),
    );
  });

  it('audit #17: status/type render as human phrases, raw codes only in tooltips', async () => {
    renderTickets();
    await screen.findByText('Printer on fire');
    // Type column + status badge are sentence-case, never the raw enum.
    const typeCells = screen.getAllByText('Incident');
    expect(typeCells.length).toBeGreaterThan(0);
    for (const el of typeCells) expect(el).toHaveAttribute('title', 'INCIDENT');
    expect(screen.queryByText('INCIDENT')).toBeNull();
    expect(screen.queryByText('IN_PROGRESS')).toBeNull();
    const statusBadge = screen.getAllByText('In progress').find((el) => el.classList.contains('op-badge'));
    expect(statusBadge).toHaveAttribute('title', 'IN_PROGRESS');
    expect(screen.getAllByText('Open').length).toBeGreaterThan(0);
  });

  it('filters status via the Show tab only — no status dropdown, no Overdue toggle button (audit #18)', async () => {
    renderTickets();
    await screen.findByText('Printer on fire');
    // The duplicate controls are gone; priority/type selects stay.
    expect(screen.queryByRole('button', { name: 'Filter tickets by status' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show overdue only' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Filter tickets by priority' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Filter tickets by type' })).toBeInTheDocument();
    // The Show tab is the single status mechanism and still sends the param.
    fireEvent.click(screen.getByRole('button', { name: /Resolved/ }));
    await waitFor(() =>
      expect(listCall((p) => p?.status === 'RESOLVED' && p?.limit === 20)).toBeTruthy(),
    );
    expect(await screen.findByText('Old laptop replaced')).toBeInTheDocument();
    expect(screen.queryByText('Printer on fire')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Resolved/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps ?status= and ?overdue= deep links working after the duplicate controls were removed (audit #18)', async () => {
    renderTickets('/tickets?status=RESOLVED');
    await screen.findByText('Old laptop replaced');
    expect(listCall((p) => p?.status === 'RESOLVED' && p?.limit === 20)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Resolved/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'Filter tickets by status' })).not.toBeInTheDocument();
  });

  it('selects the Overdue tab (not a toggle button) for ?overdue=true and sends the overdue param (audit #18)', async () => {
    renderTickets('/tickets?overdue=true');
    // T1 is due in 2h (not overdue); the mock filters overdue out.
    await waitFor(() => expect(listCall((p) => p?.overdue === true && p?.limit === 20)).toBeTruthy());
    expect(screen.getByRole('button', { name: /Overdue/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'Show overdue only' })).not.toBeInTheDocument();
  });

  it('sorts via keyboard-focusable headers and wires aria-sort', async () => {
    renderTickets();
    await screen.findByText('Printer on fire');
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Priority' }));
    await waitFor(() =>
      expect(listCall((p) => p?.sort === 'priority' && p?.order === 'asc')).toBeTruthy(),
    );
    const th = screen.getByRole('button', { name: 'Sort by Priority' }).closest('th');
    expect(th).toHaveAttribute('aria-sort', 'ascending');
  });

  it('opens the drawer from a keyboard-activated row, and ignores keydowns from inner cells', async () => {
    renderTickets();
    const titleCell = await screen.findByText('Printer on fire');
    const row = titleCell.closest('tr')!;
    // Inner-cell keydown must NOT activate (target !== currentTarget guard).
    fireEvent.keyDown(titleCell, { key: 'Enter' });
    expect(screen.queryByRole('dialog', { name: /INC-1001/ })).not.toBeInTheDocument();
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(await screen.findByRole('dialog', { name: 'Ticket INC-1001' })).toBeInTheDocument();
    expect(await screen.findByText('Smoke everywhere')).toBeInTheDocument();
  });
});

describe('OpusTickets board view', () => {
  it('renders lanes for the real statuses with counts and cards', async () => {
    renderTickets('/tickets?view=kanban');
    expect(await screen.findByRole('button', { name: /INC-1001: Printer on fire/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Open/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /In progress/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Resolved/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Closed/ })).toBeInTheDocument();
    expect(screen.getAllByText('Rita Requester').length).toBeGreaterThan(0);
    // Board fetches with the explicit cap, never an unbounded dump.
    expect(listCall((p) => p?.limit === 200)).toEqual(expect.objectContaining({ limit: 200 }));
  });

  it('marks the picked lane shown for the mobile lane-picker', async () => {
    renderTickets('/tickets?view=kanban');
    await screen.findByRole('button', { name: /INC-1001: Printer on fire/ });
    fireEvent.click(screen.getByRole('button', { name: 'In progress' }));
    const heading = screen.getByRole('heading', { name: /In progress/ });
    expect(heading.closest('section')).toHaveClass('shown');
    expect(screen.getByRole('button', { name: /INC-1002: VPN drops/ })).toBeInTheDocument();
  });

  it('switches Board → List via the view Choice', async () => {
    renderTickets('/tickets?view=kanban');
    await screen.findByRole('button', { name: /INC-1001: Printer on fire/ });
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(await screen.findByRole('button', { name: 'Sort by Priority' })).toBeInTheDocument();
    await waitFor(() => expect(listCall((p) => p?.limit === 20 && !p?.status)).toBeTruthy());
  });
});

describe('OpusTickets deep link + dialog', () => {
  it('fetches an off-page ticket by id for ?open= and opens its drawer', async () => {
    installListMock([T1]); // t2 not on the loaded page
    renderTickets('/tickets?open=t2');
    expect(await screen.findByRole('dialog', { name: 'Ticket INC-1002' })).toBeInTheDocument();
    expect(mockGetTicket).toHaveBeenCalledWith('t2');
    expect(screen.getByText('VPN drops constantly')).toBeInTheDocument();
  });

  it('surfaces a bad deep link as a dismissible alert, not a silent no-op', async () => {
    mockGetTicket.mockRejectedValue(new Error('gone'));
    renderTickets('/tickets?open=missing');
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/Ticket not found/)).toBeInTheDocument();
  });

  it('runs a legal status transition via PATCH …/status with the whitelisted status', async () => {
    renderTickets();
    fireEvent.click(await screen.findByRole('button', { name: /INC-1001: Printer on fire|Printer on fire/ }).catch(() => screen.getByText('Printer on fire').closest('tr')!));
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1001' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Advance to In progress/ }));
    await waitFor(() => expect(mockPatchStatus).toHaveBeenCalled());
    // TanStack v5 mutationFn receives (variables, context); the client fn
    // itself receives (id, status) — assert the client call shape.
    expect(vi.mocked(mockPatchStatus).mock.calls[0].slice(0, 2)).toEqual(['t1', 'IN_PROGRESS']);
  });

  it('surfaces a failed status transition as an alert INSIDE the dialog', async () => {
    mockPatchStatus.mockRejectedValue(new Error('illegal status transition'));
    renderTickets();
    fireEvent.click((await screen.findByText('Printer on fire')).closest('tr')!);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1001' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Advance to In progress/ }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('illegal status transition');
    expect(dialog.contains(alert)).toBe(true);
  });

  it('audit #17 round 2: drawer Priority select shows human labels, never raw enums', async () => {
    renderTickets();
    fireEvent.click((await screen.findByText('Printer on fire')).closest('tr')!);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1001' });
    const trigger = within(dialog).getByRole('button', { name: 'Ticket priority' });
    // T1 is HIGH: the trigger shows the human label, not the raw token.
    expect(trigger).toHaveTextContent(/^High$/);
    expect(trigger.textContent).not.toContain('HIGH');
    fireEvent.click(trigger);
    for (const label of ['Low', 'Medium', 'High', 'Urgent']) {
      expect(await within(dialog).findByRole('option', { name: label })).toBeInTheDocument();
    }
    for (const raw of ['LOW', 'MEDIUM', 'HIGH', 'URGENT']) {
      expect(within(dialog).queryByRole('option', { name: raw })).toBeNull();
    }
  });

  it('audit #17 round 2: thread fallback formats unknown actions, never lowercase snake', async () => {
    mockTimeline.mockResolvedValue({
      comments: [],
      changes: [
        {
          id: 'h-seat',
          actor: 'Ada Agent',
          action: 'TICKET_SEAT_GRANTED',
          at: '2026-12-22T10:00:00Z',
          details: {},
        },
        {
          id: 'h-edit',
          actor: 'Ada Agent',
          action: 'TICKET_EDIT',
          at: '2026-12-22T11:00:00Z',
          details: { ticket_type: { from: 'INCIDENT', to: 'SERVICE_REQUEST' } },
        },
      ],
      attachments: [],
    });
    renderTickets();
    fireEvent.click((await screen.findByText('Printer on fire')).closest('tr')!);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1001' });
    expect(await within(dialog).findByText(/Ticket seat granted/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/seat_granted/)).toBeNull();
    expect(within(dialog).queryByText(/TICKET_SEAT_GRANTED/)).toBeNull();
    // Sweep: the edit-diff ticket_type from/to are formatted too.
    expect(within(dialog).getByText(/type: Incident → Service request/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/INCIDENT → SERVICE_REQUEST/)).toBeNull();
  });

  it('posts a comment through the composer', async () => {
    renderTickets();
    fireEvent.click((await screen.findByText('Printer on fire')).closest('tr')!);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1001' });
    fireEvent.change(within(dialog).getByLabelText('Add a comment'), { target: { value: 'On my way' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Post comment' }));
    await waitFor(() =>
      expect(vi.mocked(mockCreateComment).mock.calls[0].slice(0, 2)).toEqual(['t1', { body: 'On my way' }]),
    );
  });

  it('writing assistant on the reply composer requests ticket_reply and applies into the draft', async () => {
    mockAiAssist.mockResolvedValue({ suggestion: 'On my way, will check now.', mode: 'proofread', model: 'mimo-v2.5' });
    renderTickets();
    fireEvent.click((await screen.findByText('Printer on fire')).closest('tr')!);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1001' });
    const reply = within(dialog).getByLabelText('Add a comment');
    fireEvent.change(reply, { target: { value: 'on my way will chek now' } });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Improve writing' }));
    await waitFor(() => expect(mockAiAssist).toHaveBeenCalled());
    expect(vi.mocked(mockAiAssist).mock.calls[0][0]).toEqual({
      mode: 'proofread',
      text: 'on my way will chek now',
      field: 'ticket_reply',
    });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Use suggestion' }));
    await waitFor(() => expect(reply).toHaveValue('On my way, will check now.'));
  });
});

describe('OpusTickets states + new ticket', () => {
  it('shows the empty state with a New ticket action when the server returns zero', async () => {
    installListMock([]);
    renderTickets();
    expect(await screen.findByText(/No tickets match the current filters/)).toBeInTheDocument();
  });

  it('shows error + Retry instead of an empty list when the fetch fails', async () => {
    mockListTickets.mockRejectedValue(new Error('boom'));
    renderTickets();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Couldn.t load tickets/);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('shows a loading description while the first fetch is in flight', async () => {
    mockListTickets.mockReturnValue(new Promise(() => {}));
    renderTickets();
    expect(await screen.findByText('Loading tickets…')).toBeInTheDocument();
  });

  it('opens the New Ticket dialog with the glass form fields', async () => {
    renderTickets();
    await screen.findByText('Printer on fire');
    fireEvent.click(screen.getByRole('button', { name: /New ticket/ }));
    const dialog = await screen.findByRole('dialog', { name: 'New Ticket' });
    expect(within(dialog).getByLabelText(/Title/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Create Ticket' })).toBeInTheDocument();
  });

  it('hides export + edit controls from EMPLOYEE (server gates stay authoritative)', async () => {
    setUser('EMPLOYEE', 'u-emp');
    renderTickets();
    await screen.findByText('Printer on fire');
    expect(screen.queryByRole('button', { name: 'Export' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Printer on fire').closest('tr')!);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1001' });
    expect(within(dialog).queryByRole('button', { name: /Advance to/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Ticket priority')).not.toBeInTheDocument();
  });
});

// keep tsc honest about the mocked client fns used above
export const _types = [listTickets, getTicket, getTicketTimeline, patchTicketStatus, updateTicket, createTicketComment, listUsers, listAssets, listCanned, getSlaPolicy, exportTicketsCsv];
