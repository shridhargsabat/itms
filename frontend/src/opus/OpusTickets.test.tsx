import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusTickets from './OpusTickets';
import { setMotionMode } from '@/motion/testing';
import {
  createTicket,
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
  setMotionMode('off');
  document.querySelectorAll('[data-mo-celebrate]').forEach((n) => n.remove());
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

  it('R15: title cell carries ID + requester underneath; no separate Requester column', async () => {
    renderTickets();
    const title = await screen.findByText('Printer on fire');
    // Eight columns now (Requester dropped): Ticket, Priority, Status,
    // Due/SLA, Type, Assignee, Asset, Updated.
    expect(screen.queryByRole('columnheader', { name: 'Requester' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('columnheader')).toHaveLength(8);
    // The requester name and ticket ID stay visible, moved under the title.
    const cell = title.closest('td')!;
    expect(cell.querySelector('.op-tkt-title-sub')).toHaveTextContent('INC-1001');
    expect(cell.querySelector('.op-tkt-title-sub')).toHaveTextContent('Rita Requester');
    expect(screen.getAllByText(/Rita Requester/).length).toBeGreaterThan(0);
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

  it('opens the sheet from a keyboard-activated row, and ignores keydowns from inner cells', async () => {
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

  it('R11: board sort sits inline on desktop and inside the Filters sheet on phone', async () => {
    // Desktop (default jsdom): the sort control is inline, no Filters button.
    renderTickets('/tickets?view=kanban');
    expect(await screen.findByRole('button', { name: 'Sort board tickets' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Filters/ })).toBeNull();
    cleanup();
    // Phone: no inline sort row; the same control lives in the Filters sheet.
    vi.stubGlobal(
      'matchMedia',
      ((query: string) => ({
        matches: query.includes('max-width'),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia,
    );
    try {
      renderTickets('/tickets?view=kanban');
      expect(await screen.findByRole('button', { name: /^Filters/ })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Sort board tickets' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
      const drawer = await screen.findByRole('dialog', { name: 'Filters' });
      expect(within(drawer).getByRole('button', { name: 'Sort board tickets' })).toBeInTheDocument();
      expect(within(drawer).getByRole('button', { name: 'Filter tickets by priority' })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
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
  it('fetches an off-page ticket by id for ?open= and opens its sheet', async () => {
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

  it('runs a legal status transition via the Status select (PATCH …/status with the whitelisted status)', async () => {
    renderTickets();
    fireEvent.click(await screen.findByRole('button', { name: /INC-1001: Printer on fire|Printer on fire/ }).catch(() => screen.getByText('Printer on fire').closest('tr')!));
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1001' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ticket status' }));
    fireEvent.click(await within(dialog).findByRole('option', { name: 'In progress' }));
    await waitFor(() => expect(mockPatchStatus).toHaveBeenCalled());
    // TanStack v5 mutationFn receives (variables, context); the client fn
    // itself receives (id, status) — assert the client call shape.
    expect(vi.mocked(mockPatchStatus).mock.calls[0].slice(0, 2)).toEqual(['t1', 'IN_PROGRESS']);
  });

  it('surfaces a failed status transition as an alert INSIDE the sheet', async () => {
    mockPatchStatus.mockRejectedValue(new Error('illegal status transition'));
    renderTickets();
    fireEvent.click((await screen.findByText('Printer on fire')).closest('tr')!);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1001' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ticket status' }));
    fireEvent.click(await within(dialog).findByRole('option', { name: 'In progress' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('illegal status transition');
    expect(dialog.contains(alert)).toBe(true);
  });

  it('audit #17 round 2: sheet Priority select shows human labels, never raw enums', async () => {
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

  it('posts a reply through the Reply-to composer', async () => {
    renderTickets();
    fireEvent.click((await screen.findByText('Printer on fire')).closest('tr')!);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1001' });
    fireEvent.change(within(dialog).getByLabelText('Reply to Rita'), { target: { value: 'On my way' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send reply' }));
    await waitFor(() =>
      expect(vi.mocked(mockCreateComment).mock.calls[0].slice(0, 2)).toEqual(['t1', { body: 'On my way' }]),
    );
  });

  it('writing assistant on the reply composer requests ticket_reply and applies into the draft', async () => {
    mockAiAssist.mockResolvedValue({ suggestion: 'On my way, will check now.', mode: 'proofread', model: 'mimo-v2.5' });
    renderTickets();
    fireEvent.click((await screen.findByText('Printer on fire')).closest('tr')!);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1001' });
    const reply = within(dialog).getByLabelText('Reply to Rita');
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

  it('writing assistant on edit-description requests ticket_description and applies into the editor field', async () => {
    mockAiAssist.mockResolvedValue({ suggestion: 'Printer is broken, needs fixing.', mode: 'proofread', model: 'mimo-v2.5' });
    renderTickets();
    fireEvent.click((await screen.findByText('Printer on fire')).closest('tr')!);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1001' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Edit title, type & description' }));
    const desc = dialog.querySelector('#op-ticket-edit-description-t1') as HTMLTextAreaElement;
    expect(desc).not.toBeNull();
    fireEvent.change(desc, { target: { value: 'printer is brokn needs fixx' } });

    // Scope to the editor form: the reply composer has its own trigger too.
    const editor = dialog.querySelector('.op-tkt-editor') as HTMLElement;
    fireEvent.click(within(editor).getByRole('button', { name: 'Improve writing' }));
    await waitFor(() => expect(mockAiAssist).toHaveBeenCalled());
    expect(vi.mocked(mockAiAssist).mock.calls[0][0]).toEqual({
      mode: 'proofread',
      text: 'printer is brokn needs fixx',
      field: 'ticket_description',
    });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Use suggestion' }));
    await waitFor(() => expect(desc).toHaveValue('Printer is broken, needs fixing.'));
  });
});

describe('OpusTickets sheet (prototype TicketDetail)', () => {
  async function openDialog(title = 'Printer on fire') {
    renderTickets();
    fireEvent.click((await screen.findByText(title)).closest('tr')!);
    return screen.findByRole('dialog', { name: /^Ticket INC-/ });
  }

  it('rec-head: ticket number eyebrow, subject h2, Status→SLA→Priority tags, no uppercase type eyebrow', async () => {
    const dialog = await openDialog();
    expect(within(dialog).getByText('INC-1001')).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: 'Printer on fire' })).toBeInTheDocument();
    const tags = dialog.querySelectorAll('.op-tkt-tags .op-badge');
    // T1: OPEN + due in 2h (Due today) + HIGH.
    expect([...tags].map((t) => t.textContent)).toEqual(['Open', 'Due today', 'High']);
    // QA t_c6dde340: no uppercase type eyebrow anywhere in the sheet.
    expect(dialog.querySelector('.op-tkt-eyebrow')).toBeNull();
    expect(dialog.querySelector('.op-tkt-rec-id')).not.toBeNull();
    expect(within(dialog).queryByText('via Email')).toBeNull();
  });

  it('field-row Status/Priority/Agent sits above the thread; entry 1 is the requester description', async () => {
    const dialog = await openDialog();
    const fieldRow = dialog.querySelector('.op-tkt-field-row')!;
    expect(fieldRow).not.toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Ticket status' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Ticket priority' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Ticket agent' })).toBeInTheDocument();
    const thread = dialog.querySelector('ol.thread')!;
    expect(thread.compareDocumentPosition(fieldRow) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    const items = thread.querySelectorAll(':scope > li');
    // Entry 1 = requester + description ('Details' fixture), then the comment.
    expect(items[0]).toHaveTextContent('Rita Requester');
    expect(items[0]).toHaveTextContent('Details');
    expect(await within(dialog).findByText('Smoke everywhere')).toBeInTheDocument();
  });

  it('staff comments get the ours style; the requester’s own comments stay tinted', async () => {
    mockTimeline.mockResolvedValue({
      comments: [
        { id: 'c1', ticket_id: 't1', author_id: 'agent-1', author_role: 'AGENT', author_name: 'Ada Agent', body: 'Staff reply', mentions: [], created_at: '2026-12-21T10:00:00Z' },
        { id: 'c2', ticket_id: 't1', author_id: 'u-req', author_role: 'EMPLOYEE', author_name: 'Rita Requester', body: 'Requester reply', mentions: [], created_at: '2026-12-21T11:00:00Z' },
      ],
      changes: [],
      attachments: [],
    });
    const dialog = await openDialog();
    const staffLi = (await within(dialog).findByText('Staff reply')).closest('li')!;
    const reqLi = within(dialog).getByText('Requester reply').closest('li')!;
    expect(staffLi).toHaveClass('ours');
    expect(reqLi).not.toHaveClass('ours');
  });

  it('Assign to me shows when unassigned and sets the assignee to the cached user', async () => {
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Assign to me' }));
    await waitFor(() =>
      expect(vi.mocked(mockUpdateTicket).mock.calls[0].slice(0, 2)).toEqual(['t1', expect.objectContaining({ assignee_id: 'u-self' })]),
    );
  });

  it('Assign to me is hidden when the ticket is already mine', async () => {
    const mine = ticket({ id: 'tm', ticket_number: 'INC-2001', title: 'Mine already', assignee_id: 'u-self', assignee_name: 'T User' });
    installListMock([mine]);
    mockGetTicket.mockResolvedValue(mine);
    const dialog = await openDialog('Mine already');
    expect(within(dialog).queryByRole('button', { name: 'Assign to me' })).toBeNull();
  });

  it('reply label is "Reply to {first name}"; Send reply disabled while empty, enabled with text', async () => {
    const dialog = await openDialog();
    expect(within(dialog).getByText('Reply to Rita')).toBeInTheDocument();
    const send = within(dialog).getByRole('button', { name: 'Send reply' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Reply to Rita'), { target: { value: 'Hi Rita' } });
    expect(send.disabled).toBe(false);
  });

  it('Resolve appears only when RESOLVED is an allowed transition and maps to it', async () => {
    // T1 is OPEN → RESOLVED is not allowed, so no Resolve button.
    const d1 = await openDialog();
    expect(within(d1).queryByRole('button', { name: 'Resolve' })).toBeNull();
  });

  it('Resolve on an IN_PROGRESS ticket patches status RESOLVED', async () => {
    renderTickets();
    fireEvent.click((await screen.findByText('VPN drops constantly')).closest('tr')!);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1002' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Resolve' }));
    await waitFor(() => expect(mockPatchStatus).toHaveBeenCalled());
    expect(vi.mocked(mockPatchStatus).mock.calls[0].slice(0, 2)).toEqual(['t2', 'RESOLVED']);
  });

  it('EMPLOYEE sees no Resolve even when RESOLVED is an allowed transition (staff-gated)', async () => {
    setUser('EMPLOYEE', 'u-emp');
    renderTickets();
    fireEvent.click((await screen.findByText('VPN drops constantly')).closest('tr')!);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1002' });
    expect(within(dialog).queryByRole('button', { name: 'Resolve' })).toBeNull();
  });

  it('Connected: requester row is a static row (no per-person route); asset row navigates to /assets?open=', async () => {
    const withAsset = ticket({
      id: 'ta', ticket_number: 'INC-2002', title: 'Asset ticket',
      asset_id: 'a1', asset_tag: 'AST-0001', asset_name: 'HP LaserJet Pro',
      status: 'IN_PROGRESS', assignee_id: 'agent-1', assignee_name: 'Ada Agent',
    });
    installListMock([withAsset]);
    mockGetTicket.mockResolvedValue(withAsset);
    mockListAssets.mockResolvedValue({
      items: [{
        id: 'a1', asset_tag: 'AST-0001', name: 'HP LaserJet Pro', category: 'PRINTER',
        serial_number: 'S1', status: 'ASSIGNED', assigned_to_user_id: 'u-req', assigned_user_name: 'Rita Requester',
        specs: {}, purchase_date: '2025-01-10T00:00:00Z',
        warranty_expiry: new Date(Date.now() + 20 * 86400e3).toISOString(),
        unit_cost: 25000, expected_eol: '2028-01-10T00:00:00Z',
        created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      }],
      total: 1,
    });
    const dialog = await openDialog('Asset ticket');
    const links = dialog.querySelector('.op-tkt-links')!;
    expect(within(links as HTMLElement).getByText('Rita Requester')).toBeInTheDocument();
    // Requester row (first) is a static div — no button, no dead ArrowRight.
    const rows = links.querySelectorAll(':scope > li > *');
    expect(rows[0].tagName).toBe('DIV');
    expect(rows[0].querySelector('button')).toBeNull();
    // Asset row is a real button (deep link exists) and closes the sheet.
    const assetRow = within(links as HTMLElement).getByRole('button', { name: /HP LaserJet Pro/ });
    expect(within(assetRow).getByText('AST-0001')).toBeInTheDocument();
    expect(await within(assetRow).findByText('Ending soon')).toBeInTheDocument();
    fireEvent.click(assetRow);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Ticket INC-2002' })).toBeNull());
  });
});

describe('OpusTickets states + new ticket', () => {
  it('shows the empty state with a New ticket action when the server returns zero', async () => {
    installListMock([]);
    renderTickets();
    const title = await screen.findByText(/No tickets match the current filters/);
    expect(title).toBeInTheDocument();
    // Genuinely empty (no filters): the single CTA is New ticket, no Clear filters.
    const empty = title.closest('.op-empty') as HTMLElement;
    expect(within(empty).getByRole('button', { name: /New ticket/ })).toBeInTheDocument();
    expect(within(empty).queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('filtered-to-zero empty state shows only Clear filters (no New ticket CTA)', async () => {
    installListMock([]);
    renderTickets('/tickets?search=nomatch-xyz');
    const title = await screen.findByText(/No tickets match “nomatch-xyz”/);
    const empty = title.closest('.op-empty') as HTMLElement;
    expect(within(empty).getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();
    expect(within(empty).queryByRole('button', { name: /New ticket/ })).toBeNull();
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
    expect(within(dialog).queryByRole('button', { name: 'Ticket status' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Ticket priority' })).not.toBeInTheDocument();
  });
});

describe('OpusTickets motion adoption (C6)', () => {
  it('C6: cascades only the first 12 new rows in full mode', async () => {
    setMotionMode('full');
    const many = Array.from({ length: 15 }, (_, i) =>
      ticket({ id: `m${i}`, ticket_number: `INC-30${String(i).padStart(2, '0')}`, title: `Bulk ticket ${i}` }),
    );
    installListMock(many);
    renderTickets();
    await screen.findByText('Bulk ticket 0');
    const rows = document.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(15);
    rows.forEach((r, i) => {
      if (i < 12) expect(r).toHaveAttribute('data-mo-item');
      else expect(r).not.toHaveAttribute('data-mo-item');
    });
    expect((rows[0] as HTMLElement).style.getPropertyValue('--mo-i')).toBe('0');
    // Stagger index caps at the shared max (8) like DataTable.
    expect((rows[11] as HTMLElement).style.getPropertyValue('--mo-i')).toBe('8');
  });

  it('C6: holds previous rows visible while a filter refetch is in flight (no flash to empty)', async () => {
    let resolveFiltered!: (v: { items: Ticket[]; total: number }) => void;
    mockListTickets.mockImplementation(async (params?: ListParams) => {
      if (params?.limit === 1) return { items: [], total: 3 };
      if (params?.status === 'RESOLVED') return new Promise((res) => { resolveFiltered = res as typeof resolveFiltered; });
      return { items: ALL, total: 3 };
    });
    renderTickets();
    await screen.findByText('Printer on fire');
    fireEvent.click(screen.getByRole('button', { name: /Resolved/ }));
    expect(await screen.findByText('Updating…')).toBeInTheDocument();
    // Previous rows are held on screen during the refetch.
    expect(screen.getByText('Printer on fire')).toBeInTheDocument();
    expect(screen.queryByText(/No tickets match/)).toBeNull();
    resolveFiltered({ items: [T3], total: 1 });
    expect(await screen.findByText('Old laptop replaced')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Printer on fire')).toBeNull());
  });

  it('C6: moves a board card to its new lane on status change — exactly one instance, node kept across in-board rerenders', async () => {
    let current = [...ALL];
    mockListTickets.mockImplementation(async (params?: ListParams) => {
      if (params?.limit === 1) return { items: [], total: current.length };
      let items = current;
      if (params?.status) items = items.filter((t) => t.status === params.status);
      const limit = params?.limit ?? current.length;
      const offset = params?.offset ?? 0;
      return { items: items.slice(offset, offset + limit), total: items.length };
    });
    mockPatchStatus.mockImplementation(async (id: string, st: string) => {
      current = current.map((t) => (t.id === id ? { ...t, status: st as Ticket['status'] } : t));
      return current.find((t) => t.id === id);
    });
    mockGetTicket.mockImplementation(async (id: string) => current.find((t) => t.id === id) ?? Promise.reject(new Error('not found')));
    renderTickets('/tickets?view=kanban');
    const card = await screen.findByRole('button', { name: /INC-1001: Printer on fire/ });
    // ul > li > button — AnimatedList owns the li wrapper in both paths
    // (this test runs in the default plain/off mode).
    expect(card.parentElement?.tagName).toBe('LI');
    expect(card.closest('ul')).not.toBeNull();
    const openLane = screen.getByRole('heading', { name: /Open/ }).closest('section')!;
    expect(within(openLane).getByRole('button', { name: /INC-1001/ })).toBe(card);
    // In-board rerender (lane picker) keeps the same DOM node — no remount.
    fireEvent.click(screen.getByRole('button', { name: 'In progress' }));
    expect(screen.getByRole('button', { name: /INC-1001: Printer on fire/ })).toBe(card);

    fireEvent.click(card);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1001' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ticket status' }));
    fireEvent.click(await within(dialog).findByRole('option', { name: 'In progress' }));
    await waitFor(() => expect(mockPatchStatus).toHaveBeenCalled());
    const progressLane = screen.getByRole('heading', { name: /In progress/ }).closest('section')!;
    await waitFor(() =>
      expect(within(progressLane).getByRole('button', { name: /INC-1001: Printer on fire/ })).toBeInTheDocument(),
    );
    expect(screen.getAllByRole('button', { name: /INC-1001: Printer on fire/ })).toHaveLength(1);
    expect(within(openLane).queryByRole('button', { name: /INC-1001/ })).toBeNull();
  });

  it('C6: confirms ticket creation with a toast via the stack API', async () => {
    // The factory mock loses its implementation to resetAllMocks between
    // tests — reinstall it here.
    vi.mocked(createTicket).mockResolvedValue({ id: 't-new' } as unknown as Awaited<ReturnType<typeof createTicket>>);
    renderTickets();
    await screen.findByText('Printer on fire');
    fireEvent.click(screen.getByRole('button', { name: /New ticket/ }));
    const dialog = await screen.findByRole('dialog', { name: 'New Ticket' });
    fireEvent.change(within(dialog).getByLabelText(/Title/), { target: { value: 'New smoke issue' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create Ticket' }));
    expect(await screen.findByText('Ticket created.')).toBeInTheDocument();
  });

  it('C6: resolve confirms with a toast, celebrates, and the status badge pops (keyed remount)', async () => {
    setMotionMode('full');
    let current = [...ALL];
    mockListTickets.mockImplementation(async (params?: ListParams) => {
      if (params?.limit === 1) return { items: [], total: current.length };
      let items = current;
      if (params?.status) items = items.filter((t) => t.status === params.status);
      const limit = params?.limit ?? current.length;
      const offset = params?.offset ?? 0;
      return { items: items.slice(offset, offset + limit), total: items.length };
    });
    mockPatchStatus.mockImplementation(async (id: string, st: string) => {
      current = current.map((t) => (t.id === id ? { ...t, status: st as Ticket['status'] } : t));
      return current.find((t) => t.id === id);
    });
    mockGetTicket.mockImplementation(async (id: string) => current.find((t) => t.id === id) ?? Promise.reject(new Error('not found')));
    renderTickets();
    fireEvent.click((await screen.findByText('VPN drops constantly')).closest('tr')!);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1002' });
    const popBefore = dialog.querySelector('[data-mo-status-pop]')!;
    expect(popBefore).not.toBeNull();
    expect(popBefore).toHaveClass('mo-pop');
    expect(popBefore).toHaveTextContent('In progress');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Resolve' }));
    expect(await screen.findByText('INC-1002 resolved.')).toBeInTheDocument();
    expect(document.querySelector('[data-mo-celebrate="check"]')).not.toBeNull();
    await waitFor(() => {
      const pop = dialog.querySelector('[data-mo-status-pop]');
      expect(pop).not.toBeNull();
      expect(pop).not.toBe(popBefore);
      expect(pop).toHaveTextContent('Resolved');
    });
  });

  it('C6: a newly posted comment slides in; existing history does not animate', async () => {
    setMotionMode('full');
    const c1 = {
      id: 'c1', ticket_id: 't1', author_id: 'u-req', body: 'Smoke everywhere',
      mentions: [] as string[], created_at: '2026-12-21T10:00:00Z', author_name: 'Rita Requester',
    };
    let comments = [c1];
    mockTimeline.mockImplementation(async () => ({ comments: [...comments], changes: [], attachments: [] }));
    mockCreateComment.mockImplementation(async () => {
      comments = [
        ...comments,
        {
          id: 'c2', ticket_id: 't1', author_id: 'agent-1', body: 'Second reply',
          mentions: [], created_at: '2026-12-22T10:00:00Z', author_name: 'Ada Agent',
        },
      ];
      return {};
    });
    renderTickets();
    fireEvent.click((await screen.findByText('Printer on fire')).closest('tr')!);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1001' });
    const firstLi = (await within(dialog).findByText('Smoke everywhere')).closest('li')!;
    expect(firstLi).not.toHaveClass('mo-reveal-sm');

    fireEvent.change(within(dialog).getByLabelText('Reply to Rita'), { target: { value: 'Second reply' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send reply' }));
    await within(dialog).findByText('Second reply', {}, { timeout: 3000 });
    await waitFor(() => {
      const li = [...dialog.querySelectorAll('li')].find((el) => el.textContent.includes('Second reply'));
      expect(li).toBeDefined();
      expect(li).toHaveClass('mo-reveal-sm');
    });
  });

  it('C6: reduced mode renders board + sheet content with no entrance animations', async () => {
    setMotionMode('reduced');
    renderTickets('/tickets?view=kanban');
    const card = await screen.findByRole('button', { name: /INC-1001: Printer on fire/ });
    expect(card).toBeInTheDocument();
    expect(document.querySelector('[data-mo-item]')).toBeNull();
    expect(document.querySelector('[data-mo-list="animated"]')).toBeNull();
    // Plain path keeps ul > li > button semantics (base parity).
    expect(card.parentElement?.tagName).toBe('LI');
    const laneList = card.closest('ul');
    expect(laneList).not.toBeNull();
    expect([...laneList!.children].every((el) => el.tagName === 'LI')).toBe(true);
    fireEvent.click(card);
    const dialog = await screen.findByRole('dialog', { name: 'Ticket INC-1001' });
    expect(dialog.querySelector('.op-tkt-tags .op-badge')?.textContent).toBe('Open');
    expect(dialog.querySelector('[data-mo-status-pop]')).toBeNull();
    expect(within(dialog).getByText('Connected')).toBeInTheDocument();
  });
});

// keep tsc honest about the mocked client fns used above
export const _types = [listTickets, getTicket, getTicketTimeline, patchTicketStatus, updateTicket, createTicketComment, listUsers, listAssets, listCanned, getSlaPolicy, exportTicketsCsv];
