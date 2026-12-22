import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WarrantyView from './Warranty';
import type { WarrantyAlert } from '@/api/types';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);
afterEach(() => {
  vi.restoreAllMocks();
});

const { mockGetWarrantyAlerts } = vi.hoisted(() => ({ mockGetWarrantyAlerts: vi.fn() }));

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getWarrantyAlerts: (...args: unknown[]) => mockGetWarrantyAlerts(...args),
  };
});

function alert(overrides: Partial<WarrantyAlert> = {}): WarrantyAlert {
  return {
    id: 'a-1',
    asset_tag: 'AST-05033',
    name: 'Cisco Switch 2960',
    status: 'ASSIGNED',
    warranty_expiry: '2022-01-01',
    days_left: -1502,
    ...overrides,
  };
}

const EXPIRED_ITEM = alert();
const EXPIRING_ITEM = alert({
  id: 'a-2',
  asset_tag: 'AST-00012',
  name: 'Dell Latitude 5440',
  warranty_expiry: '2026-12-06',
  days_left: 12,
});

mockGetWarrantyAlerts.mockImplementation((scope?: string) =>
  Promise.resolve(scope === 'expired' ? [EXPIRED_ITEM] : [EXPIRING_ITEM]),
);

function renderWarranty() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <WarrantyView />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Warranty view (task 9)', () => {
  it('filters warranty alerts by search text', async () => {
    renderWarranty();
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'Cisco' } });
    expect(screen.getByText(/AST-05033/)).toBeInTheDocument();
    expect(screen.queryByText(/Dell Latitude/)).not.toBeInTheDocument();
  });

  it('separates expired from expiring soon via tabs', async () => {
    renderWarranty();
    fireEvent.click(await screen.findByRole('tab', { name: /expired/i }));
    expect(screen.queryByText(/12d remaining/)).not.toBeInTheDocument();
    expect(screen.getByText(/AST-05033/)).toBeInTheDocument();
  });

  it('urgency bars expose text labels, not color alone', async () => {
    renderWarranty();
    const bars = await screen.findAllByRole('img', { name: /warranty/i });
    expect(bars.length).toBeGreaterThan(0);
  });
});

describe('Warranty M9 search landmark', () => {
  it('wraps the search box in a search landmark; submit keeps the live filter', async () => {
    renderWarranty();
    const box = await screen.findByRole('searchbox', { name: /search warranty alerts/i });
    const landmark = screen.getByRole('search');
    expect(landmark.tagName).toBe('FORM');
    expect(landmark).toContainElement(box);
    fireEvent.change(box, { target: { value: 'Cisco' } });
    fireEvent.submit(landmark);
    expect((box as HTMLInputElement).value).toBe('Cisco');
    expect(screen.getByText(/AST-05033/)).toBeInTheDocument();
    expect(screen.queryByText(/Dell Latitude/)).not.toBeInTheDocument();
  });
});

describe('Warranty load failures (#282)', () => {
  it('both buckets failing renders a Retry panel per bucket, and each Retry recovers its bucket', async () => {
    let failing = true;
    mockGetWarrantyAlerts.mockImplementation((scope?: string) =>
      failing
        ? Promise.reject(new Error('alerts unavailable'))
        : Promise.resolve(scope === 'expired' ? [EXPIRED_ITEM] : [EXPIRING_ITEM]),
    );
    renderWarranty();
    expect(await screen.findByText(/couldn't load expired warranty alerts/i)).toBeInTheDocument();
    expect(screen.getByText(/couldn't load expiring warranty alerts/i)).toBeInTheDocument();
    expect(screen.getAllByText(/alerts unavailable/).length).toBe(2);
    failing = false;
    const retries = screen.getAllByRole('button', { name: /retry/i });
    expect(retries).toHaveLength(2);
    for (const retry of retries) fireEvent.click(retry);
    expect(await screen.findByText(/AST-05033/)).toBeInTheDocument();
    expect(screen.getByText(/AST-00012/)).toBeInTheDocument();
  });

  it('a partial failure keeps the surviving bucket visible and offers Retry for the failed one', async () => {
    let failing = true;
    mockGetWarrantyAlerts.mockImplementation((scope?: string) =>
      failing && scope === 'expiring'
        ? Promise.reject(new Error('expiring unavailable'))
        : Promise.resolve(scope === 'expired' ? [EXPIRED_ITEM] : [EXPIRING_ITEM]),
    );
    renderWarranty();
    // Expired bucket still renders; the failed expiring bucket shows its Retry.
    expect(await screen.findByText(/AST-05033/)).toBeInTheDocument();
    expect(screen.getByText(/couldn't load expiring warranty alerts/i)).toBeInTheDocument();
    expect(screen.queryByText(/couldn't load expired warranty alerts/i)).not.toBeInTheDocument();
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText(/AST-00012/)).toBeInTheDocument();
  });
});
