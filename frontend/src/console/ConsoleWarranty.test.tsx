import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConsoleWarranty from './ConsoleWarranty';
import type { WarrantyAlert } from '@/api/types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

const expiredAlert: WarrantyAlert = {
  id: 'w1', asset_tag: 'AST-0001', name: 'Dell Latitude', status: 'ASSIGNED',
  warranty_expiry: '2026-01-01', days_left: -40,
};
const soonAlert: WarrantyAlert = {
  id: 'w2', asset_tag: 'AST-0002', name: 'HP Monitor', status: 'IN_STOCK',
  warranty_expiry: '2999-01-01', days_left: 12,
};

const h = vi.hoisted(() => ({ getWarrantyAlerts: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, getWarrantyAlerts: (...a: unknown[]) => h.getWarrantyAlerts(...a) };
});

function renderWarranty() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/warranty']}>
        <Routes>
          <Route path="/warranty" element={<ConsoleWarranty />} />
          <Route path="/assets" element={<div>ASSETS PAGE</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  h.getWarrantyAlerts.mockImplementation((scope?: string) =>
    Promise.resolve(scope === 'expired' ? [expiredAlert] : [soonAlert]),
  );
});

describe('ConsoleWarranty', () => {
  it('renders expired + expiring buckets with days-left labels', async () => {
    renderWarranty();
    expect(await screen.findByText('Dell Latitude')).toBeTruthy();
    expect(screen.getByText('HP Monitor')).toBeTruthy();
    expect(screen.getByText('40d past')).toBeTruthy();
    expect(screen.getByText('12d left')).toBeTruthy();
    expect(screen.getByText(/2 assets with a warranty expiring/)).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'All', selected: true })).toBeTruthy();
  });

  it('row click deep-links to the asset search', async () => {
    renderWarranty();
    fireEvent.click(await screen.findByRole('button', { name: /Open asset AST-0001/ }));
    expect(await screen.findByText('ASSETS PAGE')).toBeTruthy();
  });

  it('tabs support roving tabindex with ArrowRight moving focus + selection', async () => {
    renderWarranty();
    await screen.findByText('Dell Latitude');
    const expiredTab = screen.getByRole('tab', { name: 'Expired' });
    expect(expiredTab.getAttribute('tabindex')).toBe('-1');
    screen.getByRole('tab', { name: 'All' }).focus();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'All' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Expired' }).getAttribute('aria-selected')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(expiredTab));
    // Expiring bucket hidden on the expired tab.
    await waitFor(() => expect(screen.queryByText('HP Monitor')).toBeNull());
    expect(screen.getByText('Dell Latitude')).toBeTruthy();
  });

  it('a failed expired bucket shows its own Retry while expiring data still renders', async () => {
    h.getWarrantyAlerts.mockImplementation((scope?: string) =>
      scope === 'expired' ? Promise.reject(new Error('boom-expired')) : Promise.resolve([soonAlert]),
    );
    renderWarranty();
    expect(await screen.findByText("Couldn't load expired warranty alerts")).toBeTruthy();
    expect(screen.getByText('boom-expired')).toBeTruthy();
    expect(screen.getByText('HP Monitor')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('shows the no-alerts empty state when both buckets are empty', async () => {
    h.getWarrantyAlerts.mockResolvedValue([]);
    renderWarranty();
    expect(await screen.findByText('No warranty alerts right now')).toBeTruthy();
  });

  it('search filters rows after the debounce window', async () => {
    renderWarranty();
    await screen.findByText('Dell Latitude');
    fireEvent.change(screen.getByLabelText('Search warranty alerts'), { target: { value: 'monitor' } });
    await waitFor(() => expect(screen.queryByText('Dell Latitude')).toBeNull(), { timeout: 3000 });
    expect(screen.getByText('HP Monitor')).toBeTruthy();
  });
});
