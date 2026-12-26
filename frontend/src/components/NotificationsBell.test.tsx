import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NotificationsBell from './NotificationsBell';
import type { Notification } from '@/api/types';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const { mockUnread, mockList } = vi.hoisted(() => ({
  mockUnread: vi.fn(),
  mockList: vi.fn(),
}));

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getUnreadCount: (...args: unknown[]) => mockUnread(...args),
    getNotifications: (...args: unknown[]) => mockList(...args),
    markNotificationRead: () => Promise.resolve(),
    markAllNotificationsRead: () => Promise.resolve(),
  };
});

const SAMPLE: Notification = {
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

function qc() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function BellHarness({ client }: { client?: QueryClient } = {}) {
  return (
    <QueryClientProvider client={client ?? qc()}>
      <MemoryRouter>
        <NotificationsBell />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  mockUnread.mockResolvedValue({ unread: 1 });
  mockList.mockResolvedValue({ items: [SAMPLE], total: 1 });
});

describe('NotificationsBell popover (UI-06, UI-10 bell ARIA)', () => {
  it('renders unread notifications inside the popover', async () => {
    render(<BellHarness />);
    fireEvent.click(screen.getByRole('button', { name: /notifications/i }));
    expect(await screen.findByText('Ticket assigned to you')).toBeInTheDocument();
  });

  it('shows an explicit empty state and no stale badge when count is 0', async () => {
    mockUnread.mockResolvedValue({ unread: 0 });
    mockList.mockResolvedValue({ items: [], total: 0 });
    render(<BellHarness />);
    expect(screen.queryByText('1')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /notifications/i }));
    expect(await screen.findByText(/no new notifications/i)).toBeInTheDocument();
  });

  it('bell exposes expanded state and unread count', async () => {
    render(<BellHarness />);
    const bell = await screen.findByRole('button', { name: /notifications \(1 unread\)/i });
    expect(bell).toHaveAttribute('aria-expanded', 'false');
    expect(bell).toHaveAttribute('aria-haspopup', 'dialog');
  });

  it('shows an error state with retry when loading fails', async () => {
    mockList.mockRejectedValue(new Error('boom'));
    render(<BellHarness />);
    fireEvent.click(screen.getByRole('button', { name: /notifications/i }));
    expect(await screen.findByText(/couldn't load notifications/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });

  it('R4-CT-05 (#325): marking one read invalidates the notifications list too', async () => {
    const client = qc();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    render(<BellHarness client={client} />);
    fireEvent.click(screen.getByRole('button', { name: /notifications/i }));
    const item = await screen.findByText('Ticket assigned to you');
    fireEvent.click(item);
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['notifications'] }),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['unread-count'] });
  });
});

describe('NotificationsBell native popover (MWG wave C)', () => {
  function openPanel() {
    render(<BellHarness />);
    const bell = screen.getByRole('button', { name: /notifications/i });
    fireEvent.click(bell);
    const panel = document.body.querySelector('[popover="auto"]') as HTMLElement;
    expect(panel).not.toBeNull();
    return { bell, panel };
  }

  it('renders the panel as a shown native popover with measured-fixed placement', async () => {
    const { panel } = openPanel();
    expect(panel.hasAttribute('data-popover-open')).toBe(true);
    expect(panel.style.position).toBe('fixed');
    expect(panel.style.margin).toBe('0px');
    expect(await screen.findByText('Ticket assigned to you')).toBeInTheDocument();
  });

  it('native light-dismiss syncs closed and the bell stays usable', async () => {
    const { bell, panel } = openPanel();
    expect(await screen.findByText('Ticket assigned to you')).toBeInTheDocument();
    expect(bell).toHaveAttribute('aria-expanded', 'true');
    act(() => { panel.hidePopover(); });
    expect(screen.queryByText('Ticket assigned to you')).not.toBeInTheDocument();
    expect(bell).toHaveAttribute('aria-expanded', 'false');
    // Reopens cleanly after a native dismiss.
    fireEvent.click(bell);
    expect(await screen.findByText('Ticket assigned to you')).toBeInTheDocument();
  });

  it('same-gesture echo: press that light-dismisses the panel does not reopen it on click', async () => {
    const { bell, panel } = openPanel();
    expect(await screen.findByText('Ticket assigned to you')).toBeInTheDocument();
    // Real press on the open bell: pointerdown light-dismisses first.
    fireEvent.pointerDown(bell);
    act(() => { panel.hidePopover(); });
    expect(screen.queryByText('Ticket assigned to you')).not.toBeInTheDocument();
    // The click ending that press must not reopen the panel.
    fireEvent.click(bell);
    expect(screen.queryByText('Ticket assigned to you')).not.toBeInTheDocument();
    expect(bell).toHaveAttribute('aria-expanded', 'false');
    // A fresh press reopens on the first tap.
    fireEvent.pointerDown(bell);
    fireEvent.click(bell);
    expect(await screen.findByText('Ticket assigned to you')).toBeInTheDocument();
  });

  it('native Escape dismisses the panel without navigating', async () => {
    const { panel } = openPanel();
    expect(await screen.findByText('Ticket assigned to you')).toBeInTheDocument();
    act(() => { panel.hidePopover(); });
    expect(screen.queryByText('Ticket assigned to you')).not.toBeInTheDocument();
  });
});
