import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusPortalRequests from './OpusPortalRequests';
import type { Ticket } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
});

const h = vi.hoisted(() => ({
  listTickets: vi.fn(),
  getTicket: vi.fn(),
  getTicketTimeline: vi.fn(),
  createTicketComment: vi.fn(),
  patchPortalTicketStatus: vi.fn(),
  createPortalTicket: vi.fn(),
  aiTextAssist: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

function ticket(over: Partial<Ticket> & Pick<Ticket, 'id' | 'status'>): Ticket {
  return {
    ticket_number: `INC-${over.id}`,
    title: `Ticket ${over.id}`,
    description: 'It broke.',
    ticket_type: 'INCIDENT',
    priority: 'MEDIUM',
    source: undefined,
    sla_due_at: null,
    sla_escalated_at: null,
    requester_id: 'u1',
    requester_name: 'Ada Lovelace',
    assignee_id: 'u2',
    assignee_name: 'Ivy IT',
    asset_id: null,
    asset_tag: null,
    asset_name: null,
    created_at: '2026-12-20T00:00:00Z',
    updated_at: '2026-12-20T00:00:00Z',
    ...over,
  };
}

const OPEN = ticket({ id: 't-open', status: 'OPEN' });
const PROG = ticket({ id: 't-prog', status: 'IN_PROGRESS', created_at: '2026-12-22T00:00:00Z' });
const DONE = ticket({ id: 't-done', status: 'RESOLVED' });
const CLOSED = ticket({ id: 't-closed', status: 'CLOSED' });
const OTHER = ticket({ id: 't-other', status: 'OPEN', requester_id: 'u-other', title: 'Someone else ticket' });

function renderRequests(entry = '/portal/tickets') {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[entry]}>
        <OpusPortalRequests />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openRow(name: RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }));
  return screen.findByRole('dialog', { name: 'Request' });
}
beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'ada@x.com', name: 'Ada Lovelace', role: 'EMPLOYEE', department: 'IT' }));
  h.listTickets.mockResolvedValue({ items: [DONE, OPEN, OTHER, PROG, CLOSED], total: 5 });
  h.getTicketTimeline.mockResolvedValue({
    comments: [
      { id: 'c1', ticket_id: 't-open', author_id: 'u2', body: 'Looking into it.', mentions: [], created_at: '2026-12-21T00:00:00Z', author_name: 'Ivy IT' },
    ],
    changes: [],
    attachments: [],
  });
  h.createTicketComment.mockResolvedValue({});
  h.patchPortalTicketStatus.mockResolvedValue({ ...PROG, status: 'RESOLVED' });
});

describe('OpusPortalRequests', () => {
  it('filters to my tickets (even though list is unscoped shape) and sorts resolved last', async () => {
    renderRequests();
    expect(await screen.findByText('Ticket t-open')).toBeTruthy();
    expect(screen.queryByText('Someone else ticket')).toBeNull();
    const rows = screen.getAllByRole('button').filter((b) => /Ticket t-/.test(b.textContent ?? ''));
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Ticket t-prog'),
      expect.stringContaining('Ticket t-open'),
      expect.stringContaining('Ticket t-done'),
      expect.stringContaining('Ticket t-closed'),
    ]);
    // tracker labels per status
    expect(screen.getAllByLabelText('Progress: Sent').length).toBe(1);
    expect(screen.getAllByLabelText('Progress: Being worked on').length).toBe(1);
    expect(screen.getAllByLabelText('Progress: Solved').length).toBe(2);
  });

  it('OPEN sheet: reply shown, solved hidden with honest hint, thread renders', async () => {
    renderRequests();
    await openRow(/Ticket t-open/);
    expect(await screen.findByText('It broke.')).toBeTruthy();
    expect(screen.getByText('Looking into it.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /solved now/i })).toBeNull();
    expect(screen.getByText(/IT will mark this solved when the work is done/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send reply' })).toBeTruthy();
  });

  it('writing assistant on the portal reply requests portal_request and applies into the reply draft', async () => {
    h.aiTextAssist.mockResolvedValue({ suggestion: 'Thanks, it is fixed now.', mode: 'proofread', model: 'mimo-v2.5' });
    renderRequests();
    const dialog = await openRow(/Ticket t-open/);
    const reply = within(dialog).getByLabelText('Your reply') as HTMLTextAreaElement;
    fireEvent.change(reply, { target: { value: 'thanks it is fixd now' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Improve writing' }));
    await waitFor(() => expect(h.aiTextAssist).toHaveBeenCalled());
    expect(h.aiTextAssist.mock.calls[0][0]).toEqual({
      mode: 'proofread',
      text: 'thanks it is fixd now',
      field: 'portal_request',
    });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Use suggestion' }));
    await waitFor(() => expect(reply).toHaveValue('Thanks, it is fixed now.'));
  });

  it('IN_PROGRESS sheet: solved now patches RESOLVED via portal endpoint', async () => {
    renderRequests();
    await openRow(/Ticket t-prog/);
    const solved = await screen.findByRole('button', { name: /solved now/i });
    fireEvent.click(solved);
    await waitFor(() => expect(h.patchPortalTicketStatus).toHaveBeenCalledWith('t-prog', 'RESOLVED'));
  });

  it('RESOLVED/CLOSED sheets: reply hidden, reopen shown and patches OPEN', async () => {
    renderRequests();
    await openRow(/Ticket t-done/);
    expect(await screen.findByText('It broke.')).toBeTruthy();
    expect(screen.queryByLabelText('Your reply')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /It came back, reopen/ }));
    await waitFor(() => expect(h.patchPortalTicketStatus).toHaveBeenCalledWith('t-done', 'OPEN'));
    cleanup();
    renderRequests();
    await openRow(/Ticket t-closed/);
    expect(await screen.findByRole('button', { name: /It came back, reopen/ })).toBeTruthy();
    expect(screen.queryByLabelText('Your reply')).toBeNull();
  });

  it('status error renders inline in the sheet footer, not toast-only', async () => {
    h.patchPortalTicketStatus.mockRejectedValue(new Error('illegal status transition'));
    renderRequests();
    await openRow(/Ticket t-prog/);
    fireEvent.click(await screen.findByRole('button', { name: /solved now/i }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('illegal status transition');
    expect(alert.closest('[role="dialog"]')).toBeTruthy();
  });

  it('?open= off-page ticket fetches by id; unknown id shows badOpen alert in sheet', async () => {
    h.listTickets.mockResolvedValue({ items: [], total: 0 });
    h.getTicket.mockResolvedValue(ticket({ id: 't-far', status: 'OPEN', title: 'Far away ticket' }));
    renderRequests('/portal/tickets?open=t-far');
    expect(await screen.findByText('Far away ticket')).toBeTruthy();
    expect(h.getTicket).toHaveBeenCalledWith('t-far');
    cleanup();
    h.getTicket.mockRejectedValue(new Error('not found'));
    renderRequests('/portal/tickets?open=t-missing');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Couldn’t load that request');
    expect(alert.closest('[role="dialog"]')).toBeTruthy();
  });

  it('empty state copy', async () => {
    h.listTickets.mockResolvedValue({ items: [], total: 0 });
    renderRequests();
    expect(await screen.findByText('You have not asked for anything yet')).toBeTruthy();
  });
});
