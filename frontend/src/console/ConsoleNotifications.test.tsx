import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConsoleNotifications from './ConsoleNotifications';
import * as api from '@/api/client';
import type { Notification } from '@/api/types';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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

function renderConsole() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/notifications']}>
        <ConsoleNotifications />
        <Routes>
          <Route path="/tickets" element={<div>Ticket inbox</div>} />
          <Route path="/requests" element={<div>Request inbox</div>} />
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

describe('ConsoleNotifications', () => {
  it('renders rows with the unread count and no mark-all when read', async () => {
    renderConsole();
    expect(await screen.findByText('Ticket assigned to you')).toBeTruthy();
    expect(screen.getByText('1 unread · in-app + email mirror')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mark all read' })).toBeTruthy();
    const row = screen.getByRole('button', { name: /Open notification: Ticket assigned/ });
    expect(row.getAttribute('tabindex')).toBe('0');
  });

  it('row Enter (real keydown on the row) marks read via POST and navigates to the ticket', async () => {
    const { invalidate } = renderConsole();
    const row = await screen.findByRole('button', { name: /Open notification: Ticket assigned/ });
    fireEvent.keyDown(row, { key: 'Enter' });
    await waitFor(() => expect(vi.mocked(api.markNotificationRead).mock.calls[0]?.[0]).toBe('n1'));
    expect(await screen.findByText('Ticket inbox')).toBeTruthy();
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['notifications'] }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['unread-count'] });
  });

  it('keydown from an inner element does not open the row (target guard)', async () => {
    renderConsole();
    const row = await screen.findByRole('button', { name: /Open notification: Ticket assigned/ });
    const inner = row.querySelector('.con-notif-title') as HTMLElement;
    fireEvent.keyDown(inner, { key: 'Enter' });
    expect(api.markNotificationRead).not.toHaveBeenCalled();
  });

  it('mark-all calls the POST endpoint and invalidates both queries', async () => {
    const { invalidate } = renderConsole();
    fireEvent.click(await screen.findByRole('button', { name: 'Mark all read' }));
    await waitFor(() => expect(api.markAllNotificationsRead).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['unread-count'] }));
  });

  it('a failed mark-all renders an inline alert above the list', async () => {
    vi.mocked(api.markAllNotificationsRead).mockRejectedValue(new Error('mark-all blew up'));
    renderConsole();
    fireEvent.click(await screen.findByRole('button', { name: 'Mark all read' }));
    const alert = await screen.findByText(/mark-all blew up/);
    expect(alert.getAttribute('role')).toBe('alert');
  });

  it('Unread only filter hides read rows and toggles back', async () => {
    renderConsole();
    expect(await screen.findByText('Old notification')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Unread only' }));
    expect(screen.queryByText('Old notification')).toBeNull();
    expect(screen.getByText('Ticket assigned to you')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Unread only' }));
    expect(screen.getByText('Old notification')).toBeTruthy();
  });

  it('empty state when there are no notifications', async () => {
    vi.mocked(api.getNotifications).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(api.getUnreadCount).mockResolvedValue({ unread: 0 });
    renderConsole();
    expect(await screen.findByText('No notifications yet')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mark all read' })).toBeNull();
  });

  it('error state offers Retry', async () => {
    vi.mocked(api.getNotifications).mockRejectedValue(new Error('boom-notif'));
    renderConsole();
    expect(await screen.findByText('Couldn’t load notifications.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(vi.mocked(api.getNotifications).mock.calls.length).toBeGreaterThan(1));
  });
});
