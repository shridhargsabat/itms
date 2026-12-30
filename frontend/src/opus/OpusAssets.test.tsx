import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusAssets from './OpusAssets';
import type { Asset } from '@/api/types';
import { setMotionMode } from '@/motion/testing';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
  setMotionMode('off');
});

window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const {
  mockListAssets,
  mockExtend,
  mockUpdate,
  mockAssign,
  mockCreate,
  mockDocs,
  mockMoves,
  mockLifecycle,
  mockClaims,
  mockUsers,
  mockVendors,
  mockLocations,
  mockMasters,
  mockCelebrate,
} = vi.hoisted(() => ({
  mockListAssets: vi.fn(),
  mockExtend: vi.fn(),
  mockUpdate: vi.fn(),
  mockAssign: vi.fn(),
  mockCreate: vi.fn(),
  mockDocs: vi.fn(),
  mockMoves: vi.fn(),
  mockLifecycle: vi.fn(),
  mockClaims: vi.fn(),
  mockUsers: vi.fn(),
  mockVendors: vi.fn(),
  mockLocations: vi.fn(),
  mockMasters: vi.fn(),
  mockCelebrate: vi.fn(),
}));
vi.mock('@/motion', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/motion')>();
  return { ...mod, celebrate: (...a: unknown[]) => mockCelebrate(...a) };
});
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    listAssets: (...a: unknown[]) => mockListAssets(...a),
    extendAssetWarranty: (...a: unknown[]) => mockExtend(...a),
    updateAsset: (...a: unknown[]) => mockUpdate(...a),
    assignAsset: (...a: unknown[]) => mockAssign(...a),
    createAsset: (...a: unknown[]) => mockCreate(...a),
    getMasters: (...a: unknown[]) => mockMasters(...a),
    listLocations: (...a: unknown[]) => mockLocations(...a),
    listVendors: (...a: unknown[]) => mockVendors(...a),
    listUsers: (...a: unknown[]) => mockUsers(...a),
    getAssetLifecycle: (...a: unknown[]) => mockLifecycle(...a),
    listAssetMoves: (...a: unknown[]) => mockMoves(...a),
    listAssetDocuments: (...a: unknown[]) => mockDocs(...a),
    listClaims: (...a: unknown[]) => mockClaims(...a),
    createClaim: vi.fn().mockResolvedValue({ id: 'claim-1' }),
    bulkUpdateAssetStatus: vi.fn().mockResolvedValue({ updated: 1 }),
    bulkAssignAssets: vi.fn().mockResolvedValue({ updated: 1 }),
    bulkDeleteAssets: vi.fn().mockResolvedValue({ updated: 1 }),
    exportAssetsCsv: vi.fn().mockResolvedValue(undefined),
    importAssetsCsv: vi.fn().mockResolvedValue({ imported: 0, failed: [] }),
  };
});

function isoIn(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

function asset(over: Partial<Asset> & Pick<Asset, 'id' | 'asset_tag' | 'name'>): Asset {
  return {
    category: 'LAPTOP',
    serial_number: `SN-${over.id}`,
    status: 'IN_STOCK',
    assigned_to_user_id: null,
    assigned_user_name: null,
    specs: { RAM: '16GB' },
    purchase_date: isoIn(-400),
    warranty_expiry: isoIn(600),
    unit_cost: 85000,
    expected_eol: isoIn(1200),
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    current_value: 50000,
    vendor_id: null,
    vendor_name: 'Dell',
    location_id: null,
    location_name: 'Leeds HQ',
    ...over,
  };
}

const PRIYA_LAPTOP = asset({
  id: 'a1',
  asset_tag: 'AST-0001',
  name: 'Dell Latitude 7440',
  status: 'ASSIGNED',
  assigned_to_user_id: 'u-priya',
  assigned_user_name: 'Priya Sharma',
  warranty_expiry: isoIn(20),
});
const ARJUN_LAPTOP = asset({
  id: 'a2',
  asset_tag: 'AST-0002',
  name: 'HP ProBook 450',
  status: 'ASSIGNED',
  assigned_to_user_id: 'u-arjun',
  assigned_user_name: 'Arjun Mehta',
});
const STOCK = asset({ id: 'a3', asset_tag: 'AST-0003', name: 'Lenovo ThinkPad X1', status: 'IN_STOCK' });
const BROKEN = asset({ id: 'a4', asset_tag: 'AST-0004', name: 'Apple MacBook Air', status: 'MAINTENANCE' });
const SHARED = asset({
  id: 'a5',
  asset_tag: 'AST-0005',
  name: 'Fortinet Firewall 60F',
  category: 'NETWORK_DEVICE',
  status: 'ASSIGNED',
});
const RETIRED = asset({ id: 'a6', asset_tag: 'AST-0006', name: 'Old HP EliteDesk', status: 'RETIRED' });
const ALL = [PRIYA_LAPTOP, ARJUN_LAPTOP, STOCK, BROKEN, SHARED, RETIRED];

function setUser(role = 'ADMIN') {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u-self', email: 't@itms.local', name: 'T User', role, department: 'IT' }),
  );
}

function renderAssets(initialEntry = '/assets') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const res = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <OpusAssets />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return Object.assign(res, { qc });
}

beforeEach(() => {
  setUser('ADMIN');
  // afterEach resetAllMocks strips implementations — reinstall defaults.
  mockMasters.mockResolvedValue({ asset_category: [] });
  mockLocations.mockResolvedValue([]);
  mockVendors.mockResolvedValue([]);
  mockUsers.mockResolvedValue({ items: [], total: 0 });
  mockLifecycle.mockResolvedValue([]);
  mockMoves.mockResolvedValue([]);
  mockDocs.mockResolvedValue([]);
  mockClaims.mockResolvedValue([]);
  mockListAssets.mockImplementation(async () => ({ items: ALL, total: ALL.length }));
  mockExtend.mockImplementation(async (id: string) => ({
    ...PRIYA_LAPTOP,
    id,
    warranty_expiry: isoIn(385),
  }));
  mockUpdate.mockImplementation(async (id: string, input: Record<string, unknown>) => ({
    ...ALL.find((a) => a.id === id),
    ...input,
  }));
  mockAssign.mockResolvedValue(PRIYA_LAPTOP);
  mockCreate.mockResolvedValue(STOCK);
});

describe('OpusAssets', () => {
  it('renders holder groups with person, stock, maintenance, shared and retired sections', async () => {
    renderAssets();
    expect(await screen.findByRole('heading', { name: /Who has what/ })).toBeTruthy();
    await screen.findByRole('button', { name: /Dell Latitude 7440, AST-0001/ });
    expect(screen.getByText('Priya Sharma')).toBeTruthy();
    expect(screen.getByText('Arjun Mehta')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /In stock/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /In maintenance/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Shared equipment/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Retired/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Dell Latitude 7440, AST-0001/ })).toBeTruthy();
    // Cover badge honours the real expiry (20d left → Ending soon).
    expect(screen.getByText('Ending soon')).toBeTruthy();
  });

  it('R18: on phone the filter selects collapse behind one Filters button (sheet)', async () => {
    // Force the ≤640px branch for this test only (Tickets pattern).
    vi.stubGlobal(
      'matchMedia',
      ((query: string) => ({
        matches: query.includes('max-width'),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia,
    );
    try {
      renderAssets();
      await screen.findByRole('button', { name: /Dell Latitude 7440/ });
      // Inline selects are gone from the toolbar; one Filters button remains.
      expect(screen.queryByRole('button', { name: 'Category' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Sort assets' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /^Filters$/ }));
      const drawer = await screen.findByRole('dialog', { name: 'Filters' });
      expect(within(drawer).getByRole('button', { name: 'Category' })).toBeTruthy();
      expect(within(drawer).getByRole('button', { name: 'Status' })).toBeTruthy();
      expect(within(drawer).getByRole('button', { name: 'Location' })).toBeTruthy();
      expect(within(drawer).getByRole('button', { name: 'Sort assets' })).toBeTruthy();
      fireEvent.click(within(drawer).getByRole('button', { name: 'Done' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('filters by person via Find (debounced into the search param)', async () => {
    renderAssets();
    await screen.findByRole('button', { name: /Dell Latitude 7440/ });
    fireEvent.change(screen.getByLabelText('Find a person or device'), { target: { value: 'Priya' } });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /HP ProBook 450/ })).toBeNull();
    });
    expect(screen.getByRole('button', { name: /Dell Latitude 7440/ })).toBeTruthy();
  });

  it('opens the asset drawer from a row click with facts and LifeBar', async () => {
    renderAssets();
    fireEvent.click(await screen.findByRole('button', { name: /Dell Latitude 7440, AST-0001/ }));
    const dialog = await screen.findByRole('dialog', { name: /Dell Latitude 7440/ });
    expect(within(dialog).getByText('SN-a1')).toBeTruthy();
    expect(within(dialog).getByText('Priya Sharma')).toBeTruthy();
    expect(within(dialog).getByRole('img', { name: /Bought/ })).toBeTruthy();
    expect(within(dialog).getByText('Extend cover 1 year')).toBeTruthy();
  });

  it('opens from the keyboard on the row itself, but the row-keydown guard ignores inner controls', async () => {
    renderAssets();
    const row = await screen.findByRole('button', { name: /HP ProBook 450, AST-0002/ });
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(await screen.findByRole('dialog', { name: /HP ProBook 450/ })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('button', { name: /Close HP ProBook 450/ }), { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /HP ProBook 450/ })).toBeNull();
    });
    // Keydown originating on the row checkbox must not open the drawer.
    const checkbox = screen.getByLabelText(/Select HP ProBook 450/);
    fireEvent.keyDown(checkbox, { key: 'Enter' });
    expect(screen.queryByRole('dialog', { name: /HP ProBook 450/ })).toBeNull();
  });

  it('row checkbox is the first element inside the row, before the asset name (audit #13)', async () => {
    renderAssets();
    const row = await screen.findByRole('button', { name: /HP ProBook 450, AST-0002/ });
    const checkbox = within(row).getByLabelText(/Select HP ProBook 450/) as HTMLInputElement;
    expect(checkbox.className.split(/\s+/)).toContain('op-checkbox');
    // DOM order: checkbox precedes the name text inside the same row container.
    const nameEl = within(row).getByText('HP ProBook 450');
    expect(row.contains(checkbox)).toBe(true);
    expect(
      checkbox.compareDocumentPosition(nameEl) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(row.firstElementChild).toBe(checkbox);
  });

  it('extends cover via the B4 endpoint and toasts on success', async () => {
    renderAssets();
    fireEvent.click(await screen.findByRole('button', { name: /Dell Latitude 7440/ }));
    const dialog = await screen.findByRole('dialog', { name: /Dell Latitude 7440/ });
    fireEvent.click(within(dialog).getByText('Extend cover 1 year'));
    await waitFor(() => {
      expect(mockExtend).toHaveBeenCalled();
    });
    expect((mockExtend.mock.calls[0] as unknown[])[0]).toBe('a1');
    expect(await screen.findByText(/Cover on AST-0001 extended by a year/)).toBeTruthy();
  });

  it('shows extend failures as an alert inside the dialog', async () => {
    mockExtend.mockRejectedValue(new Error('Only admins can extend warranty'));
    renderAssets();
    fireEvent.click(await screen.findByRole('button', { name: /Dell Latitude 7440/ }));
    const dialog = await screen.findByRole('dialog', { name: /Dell Latitude 7440/ });
    fireEvent.click(within(dialog).getByText('Extend cover 1 year'));
    const alerts = await within(dialog).findAllByRole('alert');
    expect(alerts.some((a) => a.textContent?.includes('Only admins can extend warranty'))).toBe(true);
  });

  it('blocks drawer dismissal while an extend is pending', async () => {
    mockExtend.mockImplementation(() => new Promise(() => {}));
    renderAssets();
    fireEvent.click(await screen.findByRole('button', { name: /Dell Latitude 7440/ }));
    const dialog = await screen.findByRole('dialog', { name: /Dell Latitude 7440/ });
    fireEvent.click(within(dialog).getByText('Extend cover 1 year'));
    await waitFor(() => expect(mockExtend).toHaveBeenCalled());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: /Dell Latitude 7440/ })).toBeTruthy();
  });

  it('validates the add-asset form (name required)', async () => {
    renderAssets();
    await screen.findByRole('button', { name: /Dell Latitude 7440/ });
    fireEvent.click(screen.getByRole('button', { name: /Add asset/i }));
    const dialog = await screen.findByRole('dialog', { name: /Add Asset/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add Asset' }));
    expect(await within(dialog).findByText('Asset name is required')).toBeTruthy();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('shows the empty state when the registry is empty', async () => {
    mockListAssets.mockResolvedValue({ items: [], total: 0 });
    renderAssets();
    expect(await screen.findByText(/No assets in the registry yet/)).toBeTruthy();
    expect(screen.getByText('Assets will appear here once IT registers them.')).toBeTruthy();
  });

  it('shows an error panel with retry when the list fails', async () => {
    mockListAssets.mockRejectedValue(new Error('boom'));
    renderAssets();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Couldn’t load assets');
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('shows a loading state', async () => {
    mockListAssets.mockImplementation(() => new Promise(() => {}));
    renderAssets();
    expect(await screen.findByText('Loading assets…')).toBeTruthy();
  });

  it('hides admin controls (add, checkboxes, extend) for non-admins', async () => {
    setUser('EMPLOYEE');
    renderAssets();
    await screen.findByRole('button', { name: /Dell Latitude 7440/ });
    expect(screen.queryByRole('button', { name: /^Add asset$/i })).toBeNull();
    expect(screen.queryByLabelText(/Select Dell Latitude/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Dell Latitude 7440/ }));
    const dialog = await screen.findByRole('dialog', { name: /Dell Latitude 7440/ });
    expect(within(dialog).queryByText('Extend cover 1 year')).toBeNull();
    expect(within(dialog).queryByText('Assign')).toBeNull();
  });

  it('shows Edit for a retired asset so the restore path is reachable (Extend stays gated)', async () => {
    renderAssets();
    fireEvent.click(await screen.findByRole('button', { name: /Old HP EliteDesk, AST-0006/ }));
    const dialog = await screen.findByRole('dialog', { name: /Old HP EliteDesk/ });
    expect(within(dialog).queryByText('Extend cover 1 year')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Edit' }));
    expect(await within(dialog).findByRole('button', { name: 'Save changes' })).toBeTruthy();
    // Status options include the Retired → In stock restore path.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Status' }));
    expect(await screen.findByRole('option', { name: 'In stock' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Retired' })).toBeTruthy();
  });

  it('deep-links ?open=<uuid> to the drawer', async () => {
    renderAssets('/assets?open=a2');
    const dialog = await screen.findByRole('dialog', { name: /HP ProBook 450/ });
    expect(within(dialog).getByText('AST-0002')).toBeTruthy();
  });

  it('C7: a 200-row page animates at most 12 holder groups (shared cap)', async () => {
    setMotionMode('full');
    const many = Array.from({ length: 200 }, (_, i) =>
      asset({
        id: `m${i}`,
        asset_tag: `AST-9${String(i).padStart(3, '0')}`,
        name: `Device ${i}`,
        status: 'ASSIGNED',
        assigned_to_user_id: `holder-${i}`,
        assigned_user_name: `Holder ${i}`,
      }),
    );
    mockListAssets.mockResolvedValue({ items: many, total: many.length });
    renderAssets();
    await screen.findByRole('button', { name: /Device 0,/ });
    expect(document.querySelectorAll('.op-asset-row')).toHaveLength(200);
    const animated = document.querySelectorAll('[data-mo-item]');
    expect(animated.length).toBeGreaterThan(0);
    expect(animated.length).toBeLessThanOrEqual(12);
  });

  it('C7: reduced motion renders holder groups with content and no entrances', async () => {
    setMotionMode('reduced');
    renderAssets();
    await screen.findByRole('button', { name: /Dell Latitude 7440/ });
    expect(screen.getByText('Priya Sharma')).toBeTruthy();
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    expect(document.querySelectorAll('.mo-stagger-item')).toHaveLength(0);
  });

  it('C7: bulk bar slides in via mo-sheet with an animated selection count, without remounting holders', async () => {
    renderAssets();
    await screen.findByRole('button', { name: /Dell Latitude 7440/ });
    const holderBefore = document.querySelector('.op-holder');
    expect(holderBefore).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Select Dell Latitude 7440/));
    const bar = await screen.findByRole('region', { name: 'Bulk actions' });
    expect(bar.classList.contains('mo-sheet')).toBe(true);
    const count = bar.querySelector('[data-mo-number]');
    expect(count?.textContent).toBe('1');
    expect(bar.textContent).toContain('selected');
    // The content below the bar is not remounted by the bar appearing.
    expect(document.querySelector('.op-holder')).toBe(holderBefore);
    fireEvent.click(screen.getByLabelText(/Select HP ProBook 450/));
    await waitFor(() => expect(count?.textContent).toBe('2'));
  });

  it('C7: background refetch keeps holder DOM nodes (entrances never replay)', async () => {
    setMotionMode('full');
    const { qc } = renderAssets();
    await screen.findByRole('button', { name: /Dell Latitude 7440/ });
    const section = document.querySelector('.op-holder');
    expect(section).toBeTruthy();
    const callsBefore = mockListAssets.mock.calls.length;
    await qc.invalidateQueries({ queryKey: ['assets'] });
    await waitFor(() => expect(mockListAssets.mock.calls.length).toBeGreaterThan(callsBefore));
    await screen.findByRole('button', { name: /Dell Latitude 7440/ });
    expect(document.querySelector('.op-holder')).toBe(section);
    expect(section?.isConnected).toBe(true);
  });

  it("C7: celebrate('check') fires when an asset is added", async () => {
    renderAssets();
    await screen.findByRole('button', { name: /Dell Latitude 7440/ });
    fireEvent.click(screen.getByRole('button', { name: /Add asset/i }));
    const dialog = await screen.findByRole('dialog', { name: /Add Asset/ });
    const nameInput = dialog.querySelector('#asset-name') as HTMLInputElement;
    expect(nameInput).toBeTruthy();
    fireEvent.change(nameInput, { target: { value: 'New Test Laptop' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add Asset' }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalled());
    await waitFor(() => expect(mockCelebrate).toHaveBeenCalledWith({ kind: 'check' }));
    expect(await screen.findByText('Asset added')).toBeTruthy();
  });
});

