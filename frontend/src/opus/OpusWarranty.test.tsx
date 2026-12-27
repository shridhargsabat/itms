import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusWarranty from './OpusWarranty';
import type { Asset, WarrantyAlert } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
});

window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const { mockAlerts, mockListAssets, mockExtend, mockDocs, mockMoves, mockLifecycle, mockClaims, mockUsers, mockVendors, mockLocations, mockMasters } = vi.hoisted(() => ({
  mockAlerts: vi.fn(),
  mockListAssets: vi.fn(),
  mockExtend: vi.fn(),
  mockDocs: vi.fn(),
  mockMoves: vi.fn(),
  mockLifecycle: vi.fn(),
  mockClaims: vi.fn(),
  mockUsers: vi.fn(),
  mockVendors: vi.fn(),
  mockLocations: vi.fn(),
  mockMasters: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getWarrantyAlerts: (...a: unknown[]) => mockAlerts(...a),
    listAssets: (...a: unknown[]) => mockListAssets(...a),
    extendAssetWarranty: (...a: unknown[]) => mockExtend(...a),
    getMasters: (...a: unknown[]) => mockMasters(...a),
    listLocations: (...a: unknown[]) => mockLocations(...a),
    listVendors: (...a: unknown[]) => mockVendors(...a),
    listUsers: (...a: unknown[]) => mockUsers(...a),
    getAssetLifecycle: (...a: unknown[]) => mockLifecycle(...a),
    listAssetMoves: (...a: unknown[]) => mockMoves(...a),
    listAssetDocuments: (...a: unknown[]) => mockDocs(...a),
    listClaims: (...a: unknown[]) => mockClaims(...a),
    createClaim: vi.fn().mockResolvedValue({ id: 'claim-1' }),
    updateAsset: vi.fn().mockResolvedValue({}),
    assignAsset: vi.fn().mockResolvedValue({}),
  };
});

function isoIn(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

function alert(over: Partial<WarrantyAlert> & Pick<WarrantyAlert, 'id' | 'asset_tag' | 'name'>): WarrantyAlert {
  return {
    status: 'ASSIGNED',
    warranty_expiry: isoIn(10),
    days_left: 10,
    ...over,
  };
}

const SOON = alert({ id: 'w1', asset_tag: 'AST-1001', name: 'Dell Latitude 7440', days_left: 10, warranty_expiry: isoIn(10) });
const MID = alert({ id: 'w2', asset_tag: 'AST-1002', name: 'HP ProBook 450', days_left: 60, warranty_expiry: isoIn(60) });
const OLD = alert({
  id: 'w3',
  asset_tag: 'AST-1003',
  name: 'Lenovo ThinkPad T14',
  status: 'IN_STOCK',
  days_left: -45,
  warranty_expiry: isoIn(-45),
});
const NEAR_EOL = alert({ id: 'w4', asset_tag: 'AST-1004', name: 'Apple MacBook Air', days_left: 15, warranty_expiry: isoIn(15) });

function assetFor(a: WarrantyAlert, over: Partial<Asset> = {}): Asset {
  return {
    id: a.id,
    asset_tag: a.asset_tag,
    name: a.name,
    category: 'LAPTOP',
    serial_number: `SN-${a.id}`,
    status: a.status,
    assigned_to_user_id: 'u-priya',
    assigned_user_name: 'Priya Sharma',
    specs: {},
    purchase_date: isoIn(-700),
    warranty_expiry: a.warranty_expiry,
    unit_cost: 80000,
    expected_eol: isoIn(900),
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    vendor_name: 'Dell',
    location_name: 'Leeds HQ',
    ...over,
  };
}

const ENRICHED = [
  assetFor(SOON),
  assetFor(MID),
  assetFor(OLD, { assigned_to_user_id: null, assigned_user_name: null }),
  assetFor(NEAR_EOL, { expected_eol: isoIn(30) }),
];

function setUser(role = 'ADMIN') {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u-self', email: 't@itms.local', name: 'T User', role, department: 'IT' }),
  );
}

function renderWarranty() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <OpusWarranty />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setUser('ADMIN');
  mockMasters.mockResolvedValue({ asset_category: [] });
  mockLocations.mockResolvedValue([]);
  mockVendors.mockResolvedValue([]);
  mockUsers.mockResolvedValue({ items: [], total: 0 });
  mockLifecycle.mockResolvedValue([]);
  mockMoves.mockResolvedValue([]);
  mockDocs.mockResolvedValue([]);
  mockClaims.mockResolvedValue([]);
  mockAlerts.mockImplementation(async (scope?: string) => {
    if (scope === 'expired') return [OLD];
    if (scope === 'expiring') return [SOON, MID, NEAR_EOL];
    return [OLD, SOON, MID, NEAR_EOL];
  });
  mockListAssets.mockImplementation(async () => ({ items: ENRICHED, total: ENRICHED.length }));
  mockExtend.mockImplementation(async (id: string) => assetFor(SOON, { id, warranty_expiry: isoIn(375) }));
});

describe('OpusWarranty', () => {
  it('groups alerts into This month / Next three months / Already out of cover', async () => {
    renderWarranty();
    expect(await screen.findByRole('heading', { name: /This month/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Next three months/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Already out of cover/ })).toBeTruthy();
    expect(screen.getByText('Dell Latitude 7440')).toBeTruthy();
    expect(screen.getByText('HP ProBook 450')).toBeTruthy();
    expect(screen.getByText('Lenovo ThinkPad T14')).toBeTruthy();
    // Enrichment: owner shown on the row.
    expect(screen.getByText(/AST-1001 · Priya Sharma/)).toBeTruthy();
  });

  it('extends cover for a normal row and toasts on success', async () => {
    renderWarranty();
    const btn = await screen.findByRole('button', { name: /Extend cover for Dell Latitude 7440/ });
    fireEvent.click(btn);
    await waitFor(() => expect(mockExtend).toHaveBeenCalled());
    expect((mockExtend.mock.calls[0] as unknown[])[0]).toBe('w1');
    expect(await screen.findByText(/Cover on AST-1001 extended by a year/)).toBeTruthy();
  });

  it('disables every Extend button while one extend is pending (no double-extend)', async () => {
    mockExtend.mockImplementation(() => new Promise(() => {}));
    renderWarranty();
    const first = await screen.findByRole('button', { name: /Extend cover for Dell Latitude 7440/ });
    fireEvent.click(first);
    await waitFor(() => expect(mockExtend).toHaveBeenCalledTimes(1));
    expect(first).toBeDisabled();
    expect(screen.getByRole('button', { name: /Extend cover for HP ProBook 450/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Extend cover for Lenovo ThinkPad T14/ })).toBeDisabled();
  });

  it('shows extend failures inline as an alert by the row', async () => {
    mockExtend.mockRejectedValue(new Error('Asset not found'));
    renderWarranty();
    fireEvent.click(await screen.findByRole('button', { name: /Extend cover for Dell Latitude 7440/ }));
    const alertBox = await screen.findByRole('alert');
    expect(alertBox.textContent).toContain('Asset not found');
  });

  it('offers Plan replacement (→ asset dialog) when EOL is near', async () => {
    renderWarranty();
    expect(await screen.findByRole('button', { name: 'Plan replacement' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Extend cover for Apple MacBook Air/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Plan replacement' }));
    const dialog = await screen.findByRole('dialog', { name: /Apple MacBook Air/ });
    expect(within(dialog).getByText('AST-1004')).toBeTruthy();
  });

  it('filters by the Expired tab', async () => {
    renderWarranty();
    await screen.findByText('Dell Latitude 7440');
    fireEvent.click(screen.getByRole('tab', { name: 'Expired' }));
    await waitFor(() => {
      expect(screen.queryByText('Dell Latitude 7440')).toBeNull();
    });
    expect(screen.getByText('Lenovo ThinkPad T14')).toBeTruthy();
  });

  it('searches across tag, name and owner', async () => {
    renderWarranty();
    await screen.findByText('Dell Latitude 7440');
    fireEvent.change(screen.getByLabelText('Search asset tag or name'), { target: { value: 'AST-1002' } });
    await waitFor(() => {
      expect(screen.queryByText('Dell Latitude 7440')).toBeNull();
    });
    expect(screen.getByText('HP ProBook 450')).toBeTruthy();
  });

  it('shows the all-covered empty state only when every device has a date beyond 90 days', async () => {
    mockAlerts.mockResolvedValue([]);
    mockListAssets.mockResolvedValue({
      items: [
        assetFor(SOON, { warranty_expiry: isoIn(200) }),
        assetFor(MID, { warranty_expiry: isoIn(300) }),
      ],
      total: 2,
    });
    renderWarranty();
    expect(await screen.findByText('All devices are covered for at least three more months')).toBeTruthy();
    expect(screen.queryByText(/Everything has/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add warranty dates' })).toBeNull();
  });

  it('names undated devices instead of falsely reassuring when 0 of 2 are covered (audit #6)', async () => {
    mockAlerts.mockResolvedValue([]);
    mockListAssets.mockResolvedValue({
      items: [
        assetFor(SOON, { id: 'n1', warranty_expiry: null }),
        assetFor(MID, { id: 'n2', warranty_expiry: null }),
      ],
      total: 2,
    });
    renderWarranty();
    expect(await screen.findByText('No warranty dates recorded for 2 devices')).toBeTruthy();
    expect(screen.getByText('No warranty dates recorded for 2 devices.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add warranty dates' })).toBeTruthy();
    expect(screen.queryByText(/Everything has/)).toBeNull();
    expect(screen.queryByText(/≥ 90 days of warranty/)).toBeNull();
  });

  it('pluralises a single undated device', async () => {
    mockAlerts.mockResolvedValue([]);
    mockListAssets.mockResolvedValue({
      items: [assetFor(SOON, { id: 'n1', warranty_expiry: null })],
      total: 1,
    });
    renderWarranty();
    expect(await screen.findByText('No warranty dates recorded for 1 device')).toBeTruthy();
    expect(screen.queryByText(/1 devices/)).toBeNull();
  });

  it('does not claim cover when the assets window did not load', async () => {
    mockAlerts.mockResolvedValue([]);
    mockListAssets.mockRejectedValue(new Error('window boom'));
    renderWarranty();
    expect(await screen.findByText('No warranty alerts')).toBeTruthy();
    expect(screen.getByText(/Devices without a warranty date don't appear here/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add warranty dates' })).toBeTruthy();
    expect(screen.queryByText(/Everything has/)).toBeNull();
  });

  it('labels the expiring tab in plain wording', async () => {
    renderWarranty();
    await screen.findByText('Dell Latitude 7440');
    expect(screen.getByRole('tab', { name: 'Ending within 90 days' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /Expiring ≤90d/ })).toBeNull();
  });

  it('shows a per-scope error panel with retry while the other bucket renders', async () => {
    mockAlerts.mockImplementation(async (scope?: string) => {
      if (scope === 'expiring') throw new Error('expiring boom');
      return [OLD];
    });
    renderWarranty();
    expect(await screen.findByText('Lenovo ThinkPad T14')).toBeTruthy();
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((a) => a.textContent?.includes("Couldn't load expiring warranty alerts"))).toBe(true);
  });

  it('shows a loading state', async () => {
    mockAlerts.mockImplementation(() => new Promise(() => {}));
    renderWarranty();
    expect(await screen.findByText('Loading warranty alerts…')).toBeTruthy();
  });

  it('hides Extend for non-admins and offers View asset instead', async () => {
    setUser('EMPLOYEE');
    renderWarranty();
    await screen.findByText('Dell Latitude 7440');
    expect(screen.queryByRole('button', { name: /Extend cover for/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'View asset' }).length).toBeGreaterThan(0);
  });
});
