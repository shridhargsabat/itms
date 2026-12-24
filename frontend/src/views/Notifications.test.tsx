import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Notifications from './Notifications';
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
  id: 'n1',
  user_id: 'u1',
  kind: 'TICKET_ASSIGNED',
  title: 'Ticket assigned to you',
  body: 'TKT-1001 VPN connection drops',
  ref_type: 'ticket',
  ref_id: 't1',
  read_at: null,
  created_at: '2026-01-15T00:00:00Z',
};

beforeEach(() => {
  vi.mocked(api.getNotifications).mockResolvedValue({ items: [UNREAD], total: 1 });
  vi.mocked(api.getUnreadCount).mockResolvedValue({ unread: 1 });
  vi.mocked(api.markNotificationRead).mockResolvedValue(undefined);
  vi.mocked(api.markAllNotificationsRead).mockResolvedValue(undefined);
});

describe('Notifications error-vs-empty (#283)', () => {
  it('failed fetch renders error + Retry (not "No notifications yet"), and Retry recovers', async () => {
    vi.mocked(api.getNotifications)
      .mockRejectedValueOnce(new Error('notifications unavailable'))
      .mockResolvedValue({ items: [UNREAD], total: 1 });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/notifications']}>
          <Notifications />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/couldn't load notifications/i)).toBeInTheDocument();
    expect(screen.getByText(/notifications unavailable/)).toBeInTheDocument();
    expect(screen.queryByText(/no notifications yet/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('Ticket assigned to you')).toBeInTheDocument();
  });
});

describe('Notifications page mark-one-read (R4-CT-05, #325)', () => {
  it('invalidates the notifications list alongside unread-count', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/notifications']}>
          <Notifications />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByText('Ticket assigned to you'));
    await waitFor(() =>
      expect(vi.mocked(api.markNotificationRead).mock.calls[0]?.[0]).toBe('n1'),
    );
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['notifications'] }),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['unread-count'] });
  });
});

describe('Notifications password-reset deep link (R3-CT-06, #294)', () => {
  it("ref_type 'user' navigates to /account (and still marks read)", async () => {
    const passwordReset: Notification = {
      ...UNREAD,
      id: 'n-pw',
      kind: 'PASSWORD_RESET',
      title: 'Password reset requested',
      ref_type: 'user',
      ref_id: 'u1',
    };
    vi.mocked(api.getNotifications).mockResolvedValue({ items: [passwordReset], total: 1 });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function PathProbe() {
      const loc = useLocation();
      return <span data-testid="path">{loc.pathname}</span>;
    }
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/notifications']}>
          <PathProbe />
          <Notifications />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByText('Password reset requested'));
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/account'));
    await waitFor(() =>
      expect(vi.mocked(api.markNotificationRead).mock.calls[0]?.[0]).toBe('n-pw'),
    );
  });
});
