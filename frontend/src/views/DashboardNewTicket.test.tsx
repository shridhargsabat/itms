import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Dashboard from './Dashboard';
import { createTicket, listAssets, listTemplates, listUsers, suggestArticles } from '@/api/client';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);
afterEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
});

// KPI numbers render their final text synchronously under the shared motion
// test mode; the matchMedia stub below mirrors the OS reduced-motion path
// for any remaining media-query readers (mirrors Dashboard.test.tsx).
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

// jsdom lacks Element.scrollIntoView (Select.toggle calls it on open).
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const METRICS = {
  overdue_tickets: 3,
  asset_count: 42,
  open_tickets: 7,
  high_priority_count: 2,
  in_stock_count: 15,
  warranty_alerts_count: 4,
  onboarding_overdue: 1,
  open_requests: 6,
  license_alerts: 5,
  tickets_by_priority: [],
  assets_by_status: [],
};

// Live queries stubbed; getCachedUser stays real (localStorage-backed).
// NewTicketForm picker/create calls are vi.fn()s so the pending leg below can
// hold createTicket in flight.
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getDashboardMetrics: () => Promise.resolve(METRICS),
    getAuditLog: () => Promise.resolve({ items: [] }),
    listOverdueTickets: () => Promise.resolve({ items: [] }),
    getVelocity: () => Promise.resolve({ range: '7d', points: [] }),
    getWarrantyAlerts: () => Promise.resolve([]),
    getLicenses: () => Promise.resolve({ items: [], total: 0 }),
    listTickets: () => Promise.resolve({ items: [], total: 0 }),
    createTicket: vi.fn(),
    listAssets: vi.fn(),
    listTemplates: vi.fn(),
    listUsers: vi.fn(),
    suggestArticles: vi.fn(),
  };
});

function setUser(role: string) {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u1', email: 'a@x.com', name: 'A', role, department: 'IT' }),
  );
}

function renderDashboard() {
  localStorage.setItem('itms_theme', 'light');
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/']}>
        <Dashboard />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(listAssets).mockResolvedValue({ items: [], total: 0 });
  vi.mocked(listTemplates).mockResolvedValue([]);
  vi.mocked(listUsers).mockResolvedValue({ items: [], total: 0 });
  vi.mocked(suggestArticles).mockResolvedValue([]);
});

// jsdom does not translate Escape into the native dialog `cancel` event the
// browser fires — dispatch it directly, as Modal.test.tsx does.
function fireCancel(dialog: HTMLElement) {
  dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
}

async function openNewTicketModal() {
  setUser('ADMIN');
  renderDashboard();
  expect(await screen.findByTestId('kpi-lenses')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /new ticket/i }));
  expect(await screen.findByRole('heading', { name: 'New Ticket' })).toBeInTheDocument();
  return screen.getByRole('dialog') as HTMLDialogElement;
}

describe('Dashboard New Ticket pending dismissal (R4 review, issue 313)', () => {
  it('blocks scrim/X/Escape dismissal while a create is pending, then closes on success', async () => {
    let resolveCreate!: (v: unknown) => void;
    vi.mocked(createTicket).mockReturnValue(
      new Promise((res) => { resolveCreate = res as (v: unknown) => void; }) as unknown as ReturnType<typeof createTicket>,
    );
    const dialog = await openNewTicketModal();

    fireEvent.change(await screen.findByPlaceholderText("What's the issue?"), {
      target: { value: 'Broken VPN' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Ticket' }));

    // Modal X is disabled only once Dashboard's pending state lands.
    const closeBtn = screen.getByRole('button', { name: 'Close' });
    await waitFor(() => expect(closeBtn).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();

    const scrim = dialog.querySelector('.backdrop-blur-md') as HTMLElement;
    expect(scrim).not.toBeNull();
    fireEvent.click(scrim);
    fireEvent.click(closeBtn);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(dialog); // native-backdrop path (target === dialog)
    fireEvent.keyDown(window, { key: 'Escape' });
    fireCancel(dialog);

    expect(dialog.open).toBe(true);
    expect(screen.getByRole('heading', { name: 'New Ticket' })).toBeInTheDocument();

    // Settling the create closes through onDone — no dismissal-then-success.
    resolveCreate({ id: 't-new' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('still closes via X and scrim when not pending', async () => {
    const dialog = await openNewTicketModal();

    // X path.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Scrim path on a fresh open.
    fireEvent.click(screen.getByRole('button', { name: /new ticket/i }));
    expect(await screen.findByRole('heading', { name: 'New Ticket' })).toBeInTheDocument();
    const dialog2 = screen.getByRole('dialog') as HTMLDialogElement;
    expect(dialog2).not.toBe(dialog);
    const scrim = dialog2.querySelector('.backdrop-blur-md') as HTMLElement;
    expect(scrim).not.toBeNull();
    fireEvent.click(scrim);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
