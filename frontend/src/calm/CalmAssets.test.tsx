import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CalmAssets from './CalmAssets';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const ASSET = {
  id: 'as1', asset_tag: 'AST-0001', name: 'Dell Latitude', category: 'LAPTOP', serial_number: 'SN-1',
  status: 'ASSIGNED', assigned_to_user_id: null, assigned_user_name: 'Ada', specs: { RAM: '16GB' },
  purchase_date: '2026-01-15', warranty_expiry: '2029-01-15', unit_cost: 1000, expected_eol: null,
  created_at: '2026-01-15T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
  location_name: 'HQ / Floor 2', vendor_name: 'Dell',
};

const { mockList } = vi.hoisted(() => ({ mockList: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    listAssets: (...a: unknown[]) => mockList(...a),
    getMasters: () => Promise.resolve({ asset_category: [{ id: 'c1', family: 'asset_category', code: 'LAPTOP', label: 'Laptop', sort_order: 1, active: true, created_at: '' }], location: [], status: [], department: [] }),
    listLocations: () => Promise.resolve([]),
    listUsers: () => Promise.resolve({ items: [], total: 0 }),
    listAssetDocuments: () => Promise.resolve([]),
  };
});

window.matchMedia = ((query: string): MediaQueryList => ({
  matches: query.includes('prefers-reduced-motion'), media: query, onchange: null,
  addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

function renderAssets() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter><CalmAssets /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'a@x.com', name: 'A', role: 'ADMIN', department: 'IT' }));
  mockList.mockResolvedValue({ items: [ASSET], total: 1 });
});

describe('CalmAssets', () => {
  it('renders rows from the mocked API with calm columns', async () => {
    renderAssets();
    expect(await screen.findByText('AST-0001')).toBeTruthy();
    expect(screen.getByText('Dell Latitude')).toBeTruthy();
    expect(screen.getByText('Ada')).toBeTruthy();
    expect(screen.getByText('HQ / Floor 2')).toBeTruthy();
    expect(screen.getByText('ASSIGNED')).toBeTruthy();
    expect(screen.getAllByText(/1 asset/).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Export/ })).toBeTruthy();
  });

  it('opens the detail drawer on row click with facts and specs', async () => {
    renderAssets();
    fireEvent.click(await screen.findByText('Dell Latitude'));
    const dialog = await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    expect(dialog.textContent).toContain('SN-1');
    expect(dialog.textContent).toContain('RAM');
    expect(dialog.textContent).toContain('16GB');
    expect(screen.getByRole('button', { name: 'Assign' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete asset' })).toBeTruthy();
  });

  it('shows the empty state when no rows match', async () => {
    mockList.mockResolvedValue({ items: [], total: 0 });
    renderAssets();
    expect(await screen.findByText('No assets found')).toBeTruthy();
  });

  it('shows error + Retry when the list fails', async () => {
    mockList.mockRejectedValue(new Error('boom-list'));
    renderAssets();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('boom-list');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});
