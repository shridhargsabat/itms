import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CalmDashboard from './CalmDashboard';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const METRICS = {
  overdue_tickets: 3, asset_count: 42, open_tickets: 7, high_priority_count: 99, in_stock_count: 15,
  warranty_alerts_count: 4, onboarding_overdue: 1, open_requests: 6, license_alerts: 5,
  tickets_by_priority: [{ key: 'HIGH', count: 5 }],
  assets_by_status: [{ key: 'IN_STOCK', count: 15 }, { key: 'ASSIGNED', count: 3 }],
};
const { mockMetrics, mockAudit, mockOverdue } = vi.hoisted(() => ({
  mockMetrics: vi.fn(), mockAudit: vi.fn(), mockOverdue: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getDashboardMetrics: (...a: unknown[]) => mockMetrics(...a),
    getAuditLog: (...a: unknown[]) => mockAudit(...a),
    listOverdueTickets: (...a: unknown[]) => mockOverdue(...a),
    listTickets: () => Promise.resolve({ items: [], total: 0 }),
  };
});

window.matchMedia = ((query: string): MediaQueryList => ({
  matches: query.includes('prefers-reduced-motion'), media: query, onchange: null,
  addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

function renderDash() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter><CalmDashboard /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'a@x.com', name: 'A', role: 'ADMIN', department: 'IT' }));
  mockMetrics.mockResolvedValue(METRICS);
  mockAudit.mockResolvedValue({ items: [] });
  mockOverdue.mockResolvedValue({ items: [] });
});

describe('CalmDashboard', () => {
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
    expect(screen.getByText('15 in stock')).toBeTruthy();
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
