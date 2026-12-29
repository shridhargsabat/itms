import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Dashboard from './Dashboard';
import { ApiError } from '@/api/client';
import { setThemeMode } from '@/lib/theme';
import { setMotionMode } from '@/motion/testing';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly:
// with several tests per file one render would otherwise leak into the next.
afterEach(cleanup);
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  setMotionMode('off');
});

// KPI numbers render their final text synchronously under the shared motion
// test mode (off by default); the matchMedia stub below mirrors the OS
// reduced-motion path for any remaining media-query readers.
window.matchMedia = ((query: string): MediaQueryList => ({
  matches: query.includes('prefers-reduced-motion'),
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const METRICS = {
  overdue_tickets: 3,
  asset_count: 42,
  open_tickets: 7,
  high_priority_count: 99,
  in_stock_count: 15,
  warranty_alerts_count: 4,
  onboarding_overdue: 1,
  open_requests: 6,
  license_alerts: 5,
  // R4-CT-04 (#325): OPEN-scoped HIGH bucket (5) deliberately differs from the
  // all-status high_priority_count (99) — the card must show the bucket.
  tickets_by_priority: [
    { key: 'HIGH', count: 5 },
    { key: 'MEDIUM', count: 2 },
  ],
  assets_by_status: [],
};

// Live queries stubbed; getCachedUser stays real (localStorage-backed).
// Audit + overdue are hoisted vi.fns so failure tests (#284-wave R3-FE-28)
// can drive rejections per test; beforeEach below restores the happy defaults.
const { mockGetAuditLog, mockListOverdueTickets, mockGetDashboardMetrics } = vi.hoisted(() => ({
  mockGetAuditLog: vi.fn(),
  mockListOverdueTickets: vi.fn(),
  mockGetDashboardMetrics: vi.fn(),
}));

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getDashboardMetrics: (...args: unknown[]) => mockGetDashboardMetrics(...args),
    getAuditLog: (...args: unknown[]) => mockGetAuditLog(...args),
    listOverdueTickets: (...args: unknown[]) => mockListOverdueTickets(...args),
    // Task 8 analytics row: empty data keeps this suite hermetic (no real
    // fetch, no recharts mount — both components take the EmptyState path).
    getVelocity: () => Promise.resolve({ range: '7d', points: [] }),
    getWarrantyAlerts: () => Promise.resolve([]),
    getLicenses: () => Promise.resolve({ items: [], total: 0 }),
    // Task 9 service queue: empty keeps this suite hermetic (no real fetch).
    listTickets: () => Promise.resolve({ items: [], total: 0 }),
  };
});

// Observe Day/Night toggle calls without hitting the server push.
vi.mock('@/lib/theme', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/lib/theme')>();
  return { ...mod, setThemeMode: vi.fn() };
});

beforeEach(() => {
  mockGetAuditLog.mockResolvedValue({ items: [] });
  mockListOverdueTickets.mockResolvedValue({ items: [] });
  mockGetDashboardMetrics.mockResolvedValue(METRICS);
});

function setUser(role: string) {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u1', email: 'a@x.com', name: 'A', role, department: 'IT' }),
  );
}

function queryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderDashboard(theme: string = 'light') {
  localStorage.setItem('itms_theme', theme);
  return render(
    <QueryClientProvider client={queryClient()}>
      <MemoryRouter initialEntries={['/']}>
        <Dashboard />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Dashboard Bento shell (task 7)', () => {
  it('renders exactly 4 KPI lenses with live values and subs', async () => {
    setUser('ADMIN');
    renderDashboard();
    const section = await screen.findByTestId('kpi-lenses');
    const lenses = within(section).getAllByRole('link');
    expect(lenses).toHaveLength(4);

    expect(within(section).getByRole('link', { name: /total assets/i })).toHaveAttribute(
      'href',
      '/assets',
    );
    expect(await within(section).findByText('42')).toBeInTheDocument();
    expect(within(section).getByText('15 in stock')).toBeInTheDocument();

    expect(within(section).getByRole('link', { name: /open tickets/i })).toHaveAttribute(
      'href',
      '/tickets?status=OPEN',
    );
    // R4-CT-04 (#325): OPEN-scoped HIGH bucket, not the all-status count (99).
    expect(within(section).getByText('5 high priority')).toBeInTheDocument();
    expect(within(section).queryByText('99 high priority')).toBeNull();

    expect(within(section).getByRole('link', { name: /sla escalated/i })).toHaveAttribute(
      'href',
      '/tickets?overdue=true',
    );

    // Combined warranty + license count.
    expect(within(section).getByRole('link', { name: /warranty & license/i })).toHaveAttribute(
      'href',
      '/warranty',
    );
    expect(within(section).getByText('9')).toBeInTheDocument();
    expect(within(section).getByText('Expiring ≤ 45d')).toBeInTheDocument();
  });

  it('Day/Night buttons call setThemeMode with light/dark', async () => {
    setUser('ADMIN');
    renderDashboard();
    expect(await screen.findByTestId('kpi-lenses')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Day Glass' }));
    expect(vi.mocked(setThemeMode)).toHaveBeenCalledWith('light');
    fireEvent.click(screen.getByRole('button', { name: 'Night Glass' }));
    expect(vi.mocked(setThemeMode)).toHaveBeenCalledWith('dark');
  });

  it('secondary pills link to /onboarding and /requests', async () => {
    setUser('ADMIN');
    renderDashboard();
    const pills = await screen.findByTestId('secondary-pills');
    expect(within(pills).getByRole('link', { name: /onboarding/i })).toHaveAttribute(
      'href',
      '/onboarding',
    );
    expect(within(pills).getByRole('link', { name: /open requests/i })).toHaveAttribute(
      'href',
      '/requests',
    );
    expect(await within(pills).findByText('1')).toBeInTheDocument();
    expect(within(pills).getByText('6')).toBeInTheDocument();
  });

  it('long KPI titles truncate and the toolbar keeps its glass + sticky shell', async () => {
    setUser('ADMIN');
    renderDashboard();
    const section = await screen.findByTestId('kpi-lenses');
    for (const label of ['Total Assets', 'Open Tickets', 'SLA Escalated', 'Warranty & License']) {
      expect(within(section).getByText(label)).toHaveClass('truncate');
    }
    const toolbar = screen.getByTestId('dashboard-toolbar');
    expect(toolbar).toHaveClass('liquid-glass-panel');
    expect(toolbar).toHaveClass('rounded-[26px]');
    expect(toolbar).toHaveClass('sticky');
    expect(toolbar).toHaveClass('z-30');
    expect(
      screen.getByRole('button', { name: /new ticket/i }),
    ).toHaveClass('liquid-glass-btn-primary');
  });

  it('New Ticket trigger opens the existing modal', async () => {
    setUser('ADMIN');
    renderDashboard();
    expect(await screen.findByTestId('kpi-lenses')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /new ticket/i }));
    expect(await screen.findByRole('heading', { name: 'New Ticket' })).toBeInTheDocument();
  });

  it('header Add Asset and New Ticket share the same button geometry', async () => {
    // Regression: New Ticket was a hand-rolled px-4 py-2 text-xs button next
    // to Add Asset's canonical Button size=lg (h-10 px-4 text-sm).
    setUser('ADMIN');
    renderDashboard();
    expect(await screen.findByTestId('kpi-lenses')).toBeInTheDocument();
    for (const name of [/^add asset$/i, /new ticket/i]) {
      const btn = screen.getByRole('button', { name });
      expect(btn).toHaveClass('h-10');
      expect(btn).toHaveClass('text-sm');
    }
  });
});

describe('Dashboard activity/SLA load failures (R3-FE-28)', () => {
  it('activity failure renders an error panel with Retry, and Retry recovers the feed', async () => {
    mockGetAuditLog
      .mockRejectedValueOnce(new Error('audit unavailable'))
      .mockResolvedValue({
        items: [
          {
            id: 'al-1',
            created_at: '2026-12-22T10:00:00Z',
            actor_name: 'Priya Nair',
            action: 'CREATE',
            target_type: 'asset',
            target_id: 'a-1',
          },
        ],
      });
    setUser('EMPLOYEE');
    renderDashboard();
    expect(await screen.findByText(/couldn't load recent activity/i)).toBeInTheDocument();
    expect(screen.getByText(/audit unavailable/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('Priya Nair')).toBeInTheDocument();
  });

  it('activity 403 renders a not-permitted note without Retry', async () => {
    mockGetAuditLog.mockRejectedValue(new ApiError(403, 'Forbidden'));
    setUser('EMPLOYEE');
    renderDashboard();
    expect(await screen.findByText(/isn't available to your role/i)).toBeInTheDocument();
    expect(screen.getByText(/don't have permission to view the audit log/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
  });

  it('admin SLA Overdue failure renders an error panel with Retry, and Retry recovers the list', async () => {
    mockListOverdueTickets
      .mockRejectedValueOnce(new Error('overdue unavailable'))
      .mockResolvedValue({
        items: [
          {
            id: 't-1',
            ticket_number: 'INC-1',
            title: 'Printer down',
            priority: 'HIGH',
            sla_due_at: '2026-12-22T09:00:00Z',
          },
        ],
      });
    setUser('ADMIN');
    renderDashboard();
    expect(await screen.findByText(/couldn't load overdue tickets/i)).toBeInTheDocument();
    expect(screen.getByText(/overdue unavailable/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('INC-1')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText(/couldn't load overdue tickets/i)).not.toBeInTheDocument();
    });
  });

  it('metrics failure renders an alert with Retry (not confident zeros), and Retry recovers (GL-TKT-FE-04, #348)', async () => {
    mockGetDashboardMetrics
      .mockRejectedValueOnce(new Error('metrics unavailable'))
      .mockResolvedValue(METRICS);
    setUser('EMPLOYEE');
    renderDashboard();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/failed to load metrics/i);
    expect(alert).toHaveTextContent(/metrics unavailable/);
    // KPI lenses show placeholders, not 0, while metrics are unavailable.
    const section = await screen.findByTestId('kpi-lenses');
    expect(within(section).getAllByRole('link')[0]).toHaveTextContent('—');
    expect(within(section).queryByText('0')).not.toBeInTheDocument();

    fireEvent.click(within(alert).getByRole('button', { name: /retry/i }));
    expect(await within(section).findByText('42')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });
});

describe('Dashboard glass motion (C14)', () => {
  it('reduced mode: KPI final text immediate via shared AnimatedNumber, activity card static with no delayed entrance (M13)', async () => {
    setMotionMode('reduced');
    setUser('ADMIN');
    const { container } = renderDashboard();
    const section = await screen.findByTestId('kpi-lenses');
    // Final formatted values render synchronously in reduced mode.
    expect(await within(section).findByText('42')).toBeInTheDocument();
    expect(section.querySelectorAll('[data-mo-number]')).toHaveLength(4);
    for (const link of within(section).getAllByRole('link')) {
      expect(link).not.toHaveAttribute('data-mo-item');
    }
    // M13: the delayed fade-up entrance is gone; the activity card sits in a
    // shared Reveal that is static (final state, no entrance) when reduced.
    expect(container.querySelector('.animate-fade-up')).toBeNull();
    const activity = screen.getByTestId('bento-activity');
    expect(activity.style.animationDelay).toBe('');
    const reveal = activity.closest('[data-mo-reveal]');
    expect(reveal).not.toBeNull();
    expect(reveal).toHaveAttribute('data-mo-state', 'static');
  });

  it('full mode: KPI lenses carry shared stagger items, numbers settle on the exact API values', async () => {
    // This file stubs matchMedia to always report OS reduce, which wins over
    // a forced 'full' in currentMotionMode — lift the stub for this test.
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string): MediaQueryList => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      setMotionMode('full');
      setUser('ADMIN');
      const { container } = renderDashboard();
      const section = await screen.findByTestId('kpi-lenses');
      expect(await within(section).findByText('42')).toBeInTheDocument();
      for (const link of within(section).getAllByRole('link')) {
        expect(link).toHaveAttribute('data-mo-item');
      }
      expect(container.querySelector('.animate-fade-up')).toBeNull();
      expect(screen.getByTestId('bento-activity').closest('[data-mo-reveal]')).not.toBeNull();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
