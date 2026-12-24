import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NeuDashboard from './NeuDashboard';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

// high_priority_count (99, ALL statuses) deliberately differs from the
// tickets_by_priority HIGH bucket (5) so a dashboard reading the wrong field
// fails loudly.
const METRICS = {
  overdue_tickets: 3, asset_count: 42, open_tickets: 7, high_priority_count: 99, in_stock_count: 15,
  warranty_alerts_count: 4, onboarding_overdue: 1, open_requests: 6, license_alerts: 5,
  tickets_by_priority: [{ key: 'HIGH', count: 5 }],
  assets_by_status: [{ key: 'IN_STOCK', count: 15 }, { key: 'ASSIGNED', count: 8 }],
};
const { mockMetrics, mockAudit, mockTickets } = vi.hoisted(() => ({
  mockMetrics: vi.fn(), mockAudit: vi.fn(), mockTickets: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getDashboardMetrics: (...a: unknown[]) => mockMetrics(...a),
    getAuditLog: (...a: unknown[]) => mockAudit(...a),
    listTickets: (...a: unknown[]) => mockTickets(...a),
  };
});

window.matchMedia = ((query: string): MediaQueryList => ({
  matches: query.includes('prefers-reduced-motion'), media: query, onchange: null,
  addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

function renderDash() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter><NeuDashboard /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'a@x.com', name: 'A', role: 'ADMIN', department: 'IT' }));
  mockMetrics.mockResolvedValue(METRICS);
  mockAudit.mockResolvedValue({ items: [] });
  mockTickets.mockResolvedValue({ items: [], total: 0 });
});

describe('NeuDashboard', () => {
  it('renders the 4-metric ledger from mocked metrics, high_priority_count labelled honestly', async () => {
    renderDash();
    expect(await screen.findByText('Total Assets')).toBeTruthy();
    expect(await screen.findByText('42')).toBeTruthy();
    expect(screen.getByText('Open Tickets')).toBeTruthy();
    expect(screen.getByText('7')).toBeTruthy();
    // Honesty: high_priority_count (99, all statuses) — never "SLA risk".
    const highLink = screen.getByText('High priority').closest('a');
    expect(highLink?.getAttribute('href')).toBe('/tickets?priority=HIGH');
    expect(screen.getByText('99')).toBeTruthy();
    expect(screen.getByText('Across all statuses')).toBeTruthy();
    expect(screen.getByText('SLA at risk')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.queryByText('5')).toBeNull();
    expect(screen.getByText('Needs attention')).toBeTruthy();
    expect(screen.getByText('Recent activity')).toBeTruthy();
    expect(screen.getByText('15 in stock')).toBeTruthy();
  });

  it('queries the SLA queue with the server sort, never a client-sorted first page', async () => {
    renderDash();
    await screen.findByText('Total Assets');
    expect(mockTickets).toHaveBeenCalledWith({
      status: 'OPEN', sort: 'sla_due_at', order: 'asc', limit: 5,
    });
  });

  it('renders attention rows from the server-sorted queue', async () => {
    mockTickets.mockResolvedValue({
      items: [{
        id: 't1', ticket_number: 'INC-0001', title: 'Printer down', priority: 'HIGH',
        status: 'OPEN', sla_due_at: '2026-12-20T00:00:00Z',
      }], total: 1,
    });
    renderDash();
    expect(await screen.findByText('INC-0001')).toBeTruthy();
    expect(screen.getByText('Printer down')).toBeTruthy();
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

  it('shows honest empty states when queues are empty', async () => {
    renderDash();
    expect(await screen.findByText('Nothing needs attention right now.')).toBeTruthy();
    expect(screen.getByText('No recent activity yet.')).toBeTruthy();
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
