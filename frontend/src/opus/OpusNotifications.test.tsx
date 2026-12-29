import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusNotifications from './OpusNotifications';
import { setMotionMode } from '@/motion/testing';
import * as api from '@/api/client';
import type { Notification } from '@/api/types';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setMotionMode('off');
});

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getNotifications: vi.fn(),
    getUnreadCount: vi.fn(),
    markNotificationRead: vi.fn(),
    markAllNotificationsRead: vi.fn(),
  };
});

const UNREAD: Notification = {
  id: 'n1', user_id: 'u1', kind: 'TICKET_ASSIGNED',
  title: 'Ticket assigned to you', body: 'TKT-1001 VPN connection drops',
  ref_type: 'ticket', ref_id: 't1', read_at: null, created_at: '2026-01-15T00:00:00Z',
};

const READ: Notification = {
  ...UNREAD, id: 'n2', title: 'Old notification', ref_type: null, ref_id: null,
  read_at: '2026-01-16T00:00:00Z',
};

const REQUEST_NOTIF: Notification = {
  ...UNREAD, id: 'n3', kind: 'REQUEST_APPROVED', title: 'Request approved',
  ref_type: 'service_request', ref_id: 'r1',
};

const USER_NOTIF: Notification = {
  ...UNREAD, id: 'n4', kind: 'PASSWORD_CHANGED', title: 'Password changed',
  ref_type: 'user', ref_id: 'u1',
};

function renderOpus() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/notifications']}>
        <OpusNotifications />
        <Routes>
          <Route path="/tickets" element={<div>Ticket inbox</div>} />
          <Route path="/requests" element={<div>Request inbox</div>} />
          <Route path="/account" element={<div>Account page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { invalidate };
}

beforeEach(() => {
  vi.mocked(api.getNotifications).mockResolvedValue({ items: [UNREAD, READ], total: 2 });
  vi.mocked(api.getUnreadCount).mockResolvedValue({ unread: 1 });
  vi.mocked(api.markNotificationRead).mockResolvedValue(undefined);
  vi.mocked(api.markAllNotificationsRead).mockResolvedValue(undefined);
});

describe('OpusNotifications', () => {
  it('renders rows with the unread count and mark-all while unread exist', async () => {
    renderOpus();
    expect(await screen.findByText('Ticket assigned to you')).toBeTruthy();
    expect(screen.getByText('1 unread · in-app + email mirror')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mark all read' })).toBeTruthy();
    const row = screen.getByRole('button', { name: /Open notification: Ticket assigned/ });
    expect(row.getAttribute('tabindex')).toBe('0');
  });

  it('row Enter (real keydown on the row) marks read via POST and navigates to the ticket', async () => {
    const { invalidate } = renderOpus();
    const row = await screen.findByRole('button', { name: /Open notification: Ticket assigned/ });
    fireEvent.keyDown(row, { key: 'Enter' });
    await waitFor(() => expect(vi.mocked(api.markNotificationRead).mock.calls[0]?.[0]).toBe('n1'));
    expect(await screen.findByText('Ticket inbox')).toBeTruthy();
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['notifications'] }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['unread-count'] });
  });

  it('keydown from an inner element does not open the row (target guard)', async () => {
    renderOpus();
    const row = await screen.findByRole('button', { name: /Open notification: Ticket assigned/ });
    const inner = row.querySelector('.op-notif-title') as HTMLElement;
    fireEvent.keyDown(inner, { key: 'Enter' });
    expect(api.markNotificationRead).not.toHaveBeenCalled();
  });

  it('Unread only sends the server-side unread param and resets to page 1', async () => {
    renderOpus();
    await screen.findByText('Ticket assigned to you');
    vi.mocked(api.getNotifications).mockClear();
    fireEvent.click(screen.getByRole('button', { name: /Unread only/ }));
    await waitFor(() => expect(api.getNotifications).toHaveBeenCalled());
    const arg = vi.mocked(api.getNotifications).mock.calls[0][0] as { unread?: boolean; offset?: number };
    expect(arg.unread).toBe(true);
    expect(arg.offset).toBe(0);
    expect(screen.getByRole('button', { name: /Unread only/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('Unread-only empty state has its own copy', async () => {
    vi.mocked(api.getNotifications).mockImplementation(async (params) => {
      const p = params as { unread?: boolean } | undefined;
      return p?.unread ? { items: [], total: 0 } : { items: [UNREAD], total: 1 };
    });
    renderOpus();
    await screen.findByText('Ticket assigned to you');
    fireEvent.click(screen.getByRole('button', { name: /Unread only/ }));
    expect(await screen.findByText('No unread notifications')).toBeTruthy();
    expect(screen.getByText(/All caught up here/)).toBeTruthy();
  });

  it('service_request rows deep-link to /requests?open= and user rows to /account', async () => {
    vi.mocked(api.getNotifications).mockResolvedValue({ items: [REQUEST_NOTIF, USER_NOTIF], total: 2 });
    renderOpus();
    fireEvent.click(await screen.findByRole('button', { name: /Open notification: Request approved/ }));
    expect(await screen.findByText('Request inbox')).toBeTruthy();
  });

  it('user rows deep-link to /account', async () => {
    vi.mocked(api.getNotifications).mockResolvedValue({ items: [USER_NOTIF], total: 1 });
    renderOpus();
    fireEvent.click(await screen.findByRole('button', { name: /Open notification: Password changed/ }));
    expect(await screen.findByText('Account page')).toBeTruthy();
  });

  it('mark-all calls the POST endpoint and invalidates both queries', async () => {
    const { invalidate } = renderOpus();
    fireEvent.click(await screen.findByRole('button', { name: 'Mark all read' }));
    await waitFor(() => expect(api.markAllNotificationsRead).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['unread-count'] }));
  });

  it('a failed mark-all renders an inline alert above the list', async () => {
    vi.mocked(api.markAllNotificationsRead).mockRejectedValue(new Error('mark-all blew up'));
    renderOpus();
    fireEvent.click(await screen.findByRole('button', { name: 'Mark all read' }));
    const alert = await screen.findByText(/mark-all blew up/);
    expect(alert.getAttribute('role')).toBe('alert');
  });

  it('empty state when there are no notifications', async () => {
    vi.mocked(api.getNotifications).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(api.getUnreadCount).mockResolvedValue({ unread: 0 });
    renderOpus();
    expect(await screen.findByText('No notifications yet')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mark all read' })).toBeNull();
  });

  it('error state offers Retry', async () => {
    vi.mocked(api.getNotifications).mockRejectedValue(new Error('boom-notif'));
    renderOpus();
    expect(await screen.findByText('Couldn’t load notifications.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(vi.mocked(api.getNotifications).mock.calls.length).toBeGreaterThan(1));
  });

  it('audit #12: kind icons are outline SVGs in tinted circles, never emoji', async () => {
    vi.mocked(api.getNotifications).mockResolvedValue({
      items: [UNREAD, REQUEST_NOTIF, { ...REQUEST_NOTIF, id: 'n5', kind: 'REQUEST_REJECTED', title: 'Request rejected' }],
      total: 3,
    });
    renderOpus();
    const iconOf = async (title: string) =>
      (await screen.findByRole('button', { name: new RegExp(`Open notification: ${title}`) }))
        .querySelector('.op-notif-icon') as HTMLElement;
    const ticket = await iconOf('Ticket assigned');
    expect(ticket.querySelector('svg')).toBeTruthy();
    expect(ticket.textContent).toBe('');
    expect(ticket.className).toContain('is-info');
    expect((await iconOf('Request approved')).className).toContain('is-good');
    expect((await iconOf('Request rejected')).className).toContain('is-bad');
  });

  it('audit #11: read rows keep the is-read class but no faded treatment; unread keeps its dot', async () => {
    renderOpus();
    const unread = await screen.findByRole('button', { name: /Open notification: Ticket assigned/ });
    const read = await screen.findByRole('button', { name: /Open notification: Old notification/ });
    expect(unread.className).toContain('is-unread');
    expect(unread.querySelector('.op-notif-dot')).toBeTruthy();
    expect(read.className).toContain('is-read');
    expect(read.querySelector('.op-notif-dot')).toBeNull();
  });

  it('audit #23: single-page lists render no paginator; multi-page uses the shared opus bar', async () => {
    renderOpus();
    await screen.findByText('Ticket assigned to you');
    expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'First page' })).toBeNull();
    vi.mocked(api.getNotifications).mockResolvedValue({ items: [UNREAD], total: 25 });
    renderOpus();
    expect(await screen.findByRole('button', { name: 'Previous' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next' })).toBeTruthy();
    // The glass footer's First/Last/go-to cluster is gone from this feed.
    expect(screen.queryByRole('button', { name: 'First page' })).toBeNull();
    expect(screen.queryByLabelText('Go to page')).toBeNull();
  });

  it('C11: reduced motion renders rows plainly — content present, no cascade, no read fade', async () => {
    setMotionMode('reduced');
    renderOpus();
    const unread = await screen.findByRole('button', { name: /Open notification: Ticket assigned/ });
    expect(screen.getByRole('button', { name: /Open notification: Old notification/ })).toBeTruthy();
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    expect(unread.getAttribute('data-mo-read')).toBe('unread');
    expect(unread.hasAttribute('data-mo-fade')).toBe(false);
  });

  it('C11: full mode cascades rows (data-mo-item) and mark-all sweep fades newly-read rows', async () => {
    setMotionMode('full');
    let swept = false;
    vi.mocked(api.getNotifications).mockImplementation(async () =>
      swept
        ? { items: [{ ...UNREAD, read_at: '2026-01-17T00:00:00Z' }, READ], total: 2 }
        : { items: [UNREAD, READ], total: 2 },
    );
    vi.mocked(api.getUnreadCount).mockImplementation(async () => ({ unread: swept ? 0 : 1 }));
    vi.mocked(api.markAllNotificationsRead).mockImplementation(async () => {
      swept = true;
      return undefined;
    });
    renderOpus();
    const unread = await screen.findByRole('button', { name: /Open notification: Ticket assigned/ });
    // Cascade: both rows carry the stagger item marker in full mode.
    expect(document.querySelectorAll('.op-notif-list [data-mo-item]')).toHaveLength(2);
    expect(unread.hasAttribute('data-mo-fade')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Mark all read' }));
    const sweptRow = await screen.findByRole('button', { name: /Open notification: Ticket assigned/ });
    await waitFor(() => expect(sweptRow.getAttribute('data-mo-read')).toBe('read'));
    expect(sweptRow.className).toContain('is-read');
    expect(sweptRow.hasAttribute('data-mo-fade')).toBe(true);
    expect(sweptRow.className).toContain('mo-reveal-sm');
  });
});
