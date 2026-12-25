import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConsoleDashboard from './ConsoleDashboard';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const METRICS = {
  overdue_tickets: 3, asset_count: 42, open_tickets: 7, high_priority_count: 99, in_stock_count: 15,
  warranty_alerts_count: 4, onboarding_overdue: 1, open_requests: 6, license_alerts: 5,
  tickets_by_priority: [{ key: 'HIGH', count: 5 }],
  assets_by_status: [{ key: 'IN_STOCK', count: 15 }, { key: 'ASSIGNED', count: 3 }],
};
const { mockMetrics, mockAudit, mockOverdue, mockListTickets, mockVelocity, mockWarranty, mockLicenses, mockSlaPolicy, mockPatchStatus } = vi.hoisted(() => ({
  mockMetrics: vi.fn(), mockAudit: vi.fn(), mockOverdue: vi.fn(), mockListTickets: vi.fn(), mockVelocity: vi.fn(),
  mockWarranty: vi.fn(), mockLicenses: vi.fn(), mockSlaPolicy: vi.fn(), mockPatchStatus: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getDashboardMetrics: (...a: unknown[]) => mockMetrics(...a),
    getAuditLog: (...a: unknown[]) => mockAudit(...a),
    listOverdueTickets: (...a: unknown[]) => mockOverdue(...a),
    listTickets: (...a: unknown[]) => mockListTickets(...a),
    getVelocity: (...a: unknown[]) => mockVelocity(...a),
    getWarrantyAlerts: (...a: unknown[]) => mockWarranty(...a),
    getLicenses: (...a: unknown[]) => mockLicenses(...a),
    getSlaPolicy: (...a: unknown[]) => mockSlaPolicy(...a),
    patchTicketStatus: (...a: unknown[]) => mockPatchStatus(...a),
  };
});

window.matchMedia = ((query: string): MediaQueryList => ({
  matches: query.includes('prefers-reduced-motion'), media: query, onchange: null,
  addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

function renderDash() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter><ConsoleDashboard /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'a@x.com', name: 'A', role: 'ADMIN', department: 'IT' }));
  mockMetrics.mockResolvedValue(METRICS);
  mockAudit.mockResolvedValue({ items: [] });
  mockOverdue.mockResolvedValue({ items: [] });
  mockListTickets.mockResolvedValue({ items: [], total: 0 });
  mockVelocity.mockResolvedValue({ range: '7d', points: [] });
  mockWarranty.mockResolvedValue([]);
  mockLicenses.mockResolvedValue({ items: [], total: 0 });
  mockSlaPolicy.mockResolvedValue({});
  mockPatchStatus.mockImplementation((id: string, status: string) => Promise.resolve({ ...QUEUE_TICKET, id, status }));
});


// Recharts-in-jsdom recipe (mirrors AnalyticsRow.test.tsx) + Select stub.
class ResizeObserverStub {
  private cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) { this.cb = cb; }
  observe() { this.cb([{ contentRect: { width: 800, height: 240 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver); }
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub);
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 800 });
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 240 });
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const QUEUE_TICKET = {
  id: 't1', ticket_number: 'INC-9001', title: 'Queue widget ticket', description: 'd',
  ticket_type: 'INCIDENT', priority: 'HIGH', status: 'OPEN', sla_due_at: null,
  sla_escalated_at: null, requester_id: 'u9', requester_name: 'Ravi',
  assignee_id: null, assignee_name: null, asset_id: null, asset_tag: 'AST-1', asset_name: null,
  created_at: '2026-12-23T09:00:00Z', updated_at: '2026-12-23T09:00:00Z',
};

describe('ConsoleDashboard', () => {
  it('renders the 4-metric ledger from mocked metrics', async () => {
    renderDash();
    expect(await screen.findByText('Total Assets')).toBeTruthy();
    expect(await screen.findByText('42')).toBeTruthy();
    expect(screen.getByText('Open Tickets')).toBeTruthy();
    expect(screen.getByText('7')).toBeTruthy();
    expect(screen.getByText('SLA at risk')).toBeTruthy();
    expect(screen.getByText('Warranty expiring')).toBeTruthy();
    expect(screen.getByText('9')).toBeTruthy();
    expect(screen.getByText(/high priority/)).toBeTruthy();
    expect(screen.getByText('Needs attention')).toBeTruthy();
    expect(screen.getByText('Recent activity')).toBeTruthy();
    expect(screen.getByText('Nothing needs attention right now.')).toBeTruthy();
    expect(screen.getByText('No recent activity yet.')).toBeTruthy();
    expect(screen.getByText('No open tickets in the queue.')).toBeTruthy();
    expect(screen.getByText('15 in stock')).toBeTruthy();
  });

  it('SLA queue asks the server to sort by sla_due_at and renders in server order', async () => {
    const mk = (id: string, num: string, title: string, sla: string | null) => ({
      id, ticket_number: num, title, description: '', ticket_type: 'INCIDENT', priority: 'HIGH',
      status: 'OPEN', sla_due_at: sla, sla_escalated_at: null, requester_id: 'u9', requester_name: 'Ravi',
      assignee_id: null, assignee_name: null, asset_id: null, asset_tag: null, asset_name: null,
      created_at: '2026-12-23T09:00:00Z', updated_at: '2026-12-23T09:00:00Z',
    });
    // Fixtures arrive in server order with SLA dates OUT of chronological
    // order: if the client re-sorted, Breaching would jump first. Rendering
    // must preserve the server order verbatim (limit is enforced server-side).
    mockListTickets.mockResolvedValue({
      items: [
        mk('q1', 'INC-0101', 'Far future ticket', '2999-01-01T00:00:00Z'),
        mk('q2', 'INC-0102', 'Breaching ticket', '2020-01-01T00:00:00Z'),
        mk('q3', 'INC-0103', 'No SLA ticket', null),
      ], total: 3,
    });
    renderDash();
    expect(await screen.findByText('SLA queue')).toBeTruthy();
    await screen.findByText('Breaching ticket');
    expect(mockListTickets).toHaveBeenCalledWith(expect.objectContaining({
      status: 'OPEN', sort: 'sla_due_at', order: 'asc', limit: 8,
    }));
    const text = document.body.textContent ?? '';
    expect(text.indexOf('Far future ticket')).toBeLessThan(text.indexOf('Breaching ticket'));
    expect(text.indexOf('Breaching ticket')).toBeLessThan(text.indexOf('No SLA ticket'));
    expect(screen.getByText(/Overdue/)).toBeTruthy();
  });

  it('shows loading state while metrics are pending', () => {
    mockMetrics.mockReturnValue(new Promise(() => {}));
    renderDash();
    expect(screen.getAllByLabelText('Loading').length).toBeGreaterThan(0);
  });

  it('shows error + Retry when metrics fail (never confident zeroes)', async () => {
    mockMetrics.mockRejectedValue(new Error('boom'));
    renderDash();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('boom');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
  });

  it('renders recent audit activity rows', async () => {
    mockAudit.mockResolvedValue({
      items: [{
        id: 'a1', actor_id: 'u1', actor_name: 'Ada', action: 'ASSET_CREATED', target_type: 'asset',
        target_id: 'x1', diff: {}, created_at: '2026-12-23T10:00:00Z',
      }],
    });
    renderDash();
    expect(await screen.findByText('ASSET_CREATED')).toBeTruthy();
    expect(screen.getByText('Ada')).toBeTruthy();
  });
});

describe('ConsoleDashboard analytics widgets + pause toggle (D1-D2)', () => {
  it('renders VelocityChart, ExpiringSoon and ServiceQueue in family variant', async () => {
    mockVelocity.mockResolvedValue({ range: '7d', points: [{ day: 'Mon', incidents: 3, requests: 1, resolved: 2 }] });
    mockWarranty.mockResolvedValue([{ id: 'w1', asset_tag: 'AST-1', name: 'Expiring widget asset', status: 'IN_STOCK', warranty_expiry: '2027-01-01', days_left: 12 }]);
    mockListTickets.mockResolvedValue({ items: [QUEUE_TICKET], total: 1 });
    renderDash();
    expect(await screen.findByText('Service Velocity & Resolution')).toBeTruthy();
    expect(screen.getByTestId('analytics-row')).toBeTruthy();
    expect(screen.getByTestId('velocity-chart').getAttribute('data-variant')).toBe('console');
    expect(screen.getByTestId('expiring-soon').getAttribute('data-variant')).toBe('console');
    expect(await screen.findByText('Expiring widget asset')).toBeTruthy();
    expect(screen.getByText('12d')).toBeTruthy();
    const queue = await screen.findByTestId('service-queue');
    expect(queue.getAttribute('data-variant')).toBe('console');
    expect(await within(queue).findByText('INC-9001')).toBeTruthy();
    expect(mockVelocity).toHaveBeenCalledWith('7d');
    expect(mockWarranty).toHaveBeenCalledWith('expiring');
  });

  it('staff status change in the queue drawer calls patchTicketStatus', async () => {
    mockListTickets.mockResolvedValue({ items: [QUEUE_TICKET], total: 1 });
    renderDash();
    const queue = await screen.findByTestId('service-queue');
    fireEvent.click(await within(queue).findByText('INC-9001'));
    const drawer = await screen.findByTestId('service-queue-drawer');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Update Status' }));
    fireEvent.click(await screen.findByRole('option', { name: 'IN PROGRESS' }));
    expect(await within(drawer).findByText('Status updated to IN_PROGRESS')).toBeTruthy();
    expect(mockPatchStatus).toHaveBeenCalledWith('t1', 'IN_PROGRESS');
  });

  it('EMPLOYEE sees the queue rows but no status mutation (Glass role gate)', async () => {
    localStorage.setItem('itms_user', JSON.stringify({ id: 'u9', email: 'e@x.com', name: 'E', role: 'EMPLOYEE', department: 'IT' }));
    mockListTickets.mockResolvedValue({ items: [QUEUE_TICKET], total: 1 });
    renderDash();
    const queue = await screen.findByTestId('service-queue');
    fireEvent.click(await within(queue).findByText('INC-9001'));
    const drawer = await screen.findByTestId('service-queue-drawer');
    expect(within(drawer).queryByRole('button', { name: 'Update Status' })).toBeNull();
    expect(mockPatchStatus).not.toHaveBeenCalled();
  });

  it('pause toggle stops the 30s audit refetch and resume restarts it (fake timers)', async () => {
    vi.useFakeTimers();
    try {
      renderDash();
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const callsAfterLoad = mockAudit.mock.calls.length;
      expect(callsAfterLoad).toBeGreaterThan(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(mockAudit.mock.calls.length).toBeGreaterThan(callsAfterLoad);
      const locked = mockAudit.mock.calls.length;
      fireEvent.click(screen.getByRole('button', { name: 'Pause auto-refresh' }));
      expect(screen.getByRole('button', { name: 'Resume auto-refresh' }).getAttribute('aria-pressed')).toBe('true');
      await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
      expect(mockAudit.mock.calls.length).toBe(locked);
      fireEvent.click(screen.getByRole('button', { name: 'Resume auto-refresh' }));
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(mockAudit.mock.calls.length).toBeGreaterThan(locked);
    } finally {
      vi.useRealTimers();
    }
  });
});
