import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NeuAssets from './NeuAssets';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const ASSET = {
  id: 'as1', asset_tag: 'AST-0001', name: 'Dell Latitude', category: 'LAPTOP', serial_number: 'SN-1',
  status: 'ASSIGNED', assigned_to_user_id: null, assigned_user_name: 'Ada', specs: { RAM: '16GB' },
  purchase_date: '2026-01-15', warranty_expiry: '2029-01-15', unit_cost: 1000, expected_eol: null,
  created_at: '2026-01-15T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
  location_name: 'HQ / Floor 2', vendor_name: 'Dell', vendor_id: 'v1',
};

const { mockList, mockUpdate, mockDocs, mockDelete, mockUsers, mockBulkAssign, mockBulkStatus, mockExport, mockLifecycle, mockMoves, mockClaims, mockCreateClaim, mockVendors } = vi.hoisted(() => ({ mockList: vi.fn(), mockUpdate: vi.fn(), mockDocs: vi.fn(), mockDelete: vi.fn(), mockUsers: vi.fn(), mockBulkAssign: vi.fn(), mockBulkStatus: vi.fn(), mockExport: vi.fn(), mockLifecycle: vi.fn(), mockMoves: vi.fn(), mockClaims: vi.fn(), mockCreateClaim: vi.fn(), mockVendors: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    listAssets: (...a: unknown[]) => mockList(...a),
    updateAsset: (...a: unknown[]) => mockUpdate(...a),
    bulkDeleteAssets: (...a: unknown[]) => mockDelete(...a),
    bulkAssignAssets: (...a: unknown[]) => mockBulkAssign(...a),
    bulkUpdateAssetStatus: (...a: unknown[]) => mockBulkStatus(...a),
    exportAssetsCsv: (...a: unknown[]) => mockExport(...a),
    getAssetLifecycle: (...a: unknown[]) => mockLifecycle(...a),
    listAssetMoves: (...a: unknown[]) => mockMoves(...a),
    listClaims: (...a: unknown[]) => mockClaims(...a),
    createClaim: (...a: unknown[]) => mockCreateClaim(...a),
    listVendors: (...a: unknown[]) => mockVendors(...a),
    getMasters: () => Promise.resolve({ asset_category: [{ id: 'c1', family: 'asset_category', code: 'LAPTOP', label: 'Laptop', sort_order: 1, active: true, created_at: '' }], location: [], status: [], department: [] }),
    listLocations: () => Promise.resolve([]),
    listUsers: (...a: unknown[]) => mockUsers(...a),
    listAssetDocuments: (...a: unknown[]) => mockDocs(...a),
  };
});

window.matchMedia = ((query: string): MediaQueryList => ({
  matches: query.includes('prefers-reduced-motion'), media: query, onchange: null,
  addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;
// The shared Select calls scrollIntoView when its menu opens (jsdom has none).
window.HTMLElement.prototype.scrollIntoView = vi.fn();

function renderAssets() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter><NeuAssets /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'a@x.com', name: 'A', role: 'ADMIN', department: 'IT' }));
  mockList.mockResolvedValue({ items: [ASSET], total: 1 });
  mockDocs.mockResolvedValue([]);
  mockUpdate.mockResolvedValue(ASSET);
  mockDelete.mockResolvedValue({ deleted: 1 });
  mockUsers.mockResolvedValue({ items: [], total: 0 });
  mockBulkAssign.mockResolvedValue({ updated: 1 });
  mockBulkStatus.mockResolvedValue({ updated: 1 });
  mockExport.mockResolvedValue(undefined);
  mockLifecycle.mockResolvedValue([]);
  mockMoves.mockResolvedValue([]);
  mockClaims.mockResolvedValue([]);
  mockCreateClaim.mockResolvedValue({ id: 'c-new' });
  mockVendors.mockResolvedValue([{ id: 'v1', name: 'Dell' }]);
});

describe('NeuAssets', () => {
  it('renders rows from the mocked API with neu columns', async () => {
    renderAssets();
    expect(await screen.findByText('AST-0001')).toBeTruthy();
    expect(screen.getByText('Dell Latitude')).toBeTruthy();
    expect(screen.getByText('Ada')).toBeTruthy();
    expect(screen.getByText('HQ / Floor 2')).toBeTruthy();
    expect(screen.getByText('ASSIGNED')).toBeTruthy();
    expect(screen.getAllByText(/1 asset/).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Export/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Import/ })).toBeTruthy();
  });

  it('shows skeleton rows while the list is loading', async () => {
    mockList.mockReturnValue(new Promise(() => {}));
    const { container } = renderAssets();
    await screen.findByText('Tag');
    expect(container.querySelectorAll('.neu-skel').length).toBeGreaterThan(0);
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

  // #254: the drawer assignee picker searches users on the server and
  // shows an honest cap notice instead of one silently-clamped page.
  it('assignee picker searches server-side and shows the cap notice', async () => {
    mockUsers.mockImplementation((params: { search?: string }) =>
      Promise.resolve(
        params?.search === 'bea'
          ? { items: [{ id: 'u-bea', name: 'Bea', email: 'bea@x.com' }], total: 612 }
          : { items: [], total: 0 },
      ),
    );
    renderAssets();
    fireEvent.click(await screen.findByText('Dell Latitude'));
    await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    const search = await screen.findByLabelText(/search users/i);
    fireEvent.change(search, { target: { value: 'bea' } });
    await waitFor(() => expect(mockUsers).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 500, search: 'bea' }),
    ));
    expect(await screen.findByText(/showing first 1 of 612 users/i)).toBeTruthy();
  });

  // #254 round 2: assignee search is debounced (~300ms) so multi-char
  // typing issues ONE server search, not one per keystroke.
  it('debounces assignee search: multi-char typing issues one search call after 300ms', async () => {
    mockUsers.mockResolvedValue({ items: [{ id: 'u-bea', name: 'Bea', email: 'bea@x.com' }], total: 1 });
    renderAssets();
    fireEvent.click(await screen.findByText('Dell Latitude'));
    await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    const search = await screen.findByLabelText(/search users/i);
    await waitFor(() => expect(mockUsers).toHaveBeenCalled());
    mockUsers.mockClear();
    vi.useFakeTimers();
    try {
      fireEvent.change(search, { target: { value: 'b' } });
      fireEvent.change(search, { target: { value: 'be' } });
      fireEvent.change(search, { target: { value: 'bea' } });
      expect(mockUsers.mock.calls.filter(
        (c) => (c[0] as { search?: string } | undefined)?.search,
      )).toHaveLength(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      const searches = mockUsers.mock.calls
        .map((c) => (c[0] as { search?: string } | undefined)?.search)
        .filter(Boolean);
      expect(searches).toEqual(['bea']);
    } finally {
      vi.useRealTimers();
    }
  });

  // #254 round 2: typing a search that excludes the selected assignee
  // clears the selection (matching glass) — Assign must never act on an
  // invisible user. The trigger falls back to the always-present
  // "Unassigned" option instead of the stale name.
  it('clears the assignee selection when the search changes', async () => {
    mockList.mockResolvedValue({
      items: [{ ...ASSET, assigned_to_user_id: 'u-bea', assigned_user_name: 'Bea' }],
      total: 1,
    });
    mockUsers.mockImplementation((params: { search?: string }) =>
      Promise.resolve(
        params?.search
          ? { items: [], total: 0 }
          : { items: [{ id: 'u-bea', name: 'Bea', email: 'bea@x.com' }], total: 1 },
      ),
    );
    renderAssets();
    fireEvent.click(await screen.findByText('Dell Latitude'));
    await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    const trigger = await screen.findByRole('button', { name: 'Assignee' });
    await waitFor(() => expect(trigger.textContent).toContain('Bea'));
    const search = await screen.findByLabelText(/search users/i);
    fireEvent.change(search, { target: { value: 'zzz' } });
    await waitFor(() => expect(trigger.textContent).toContain('Unassigned'));
    expect(trigger.textContent).not.toContain('Bea');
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

  it('headers carry scope="col"', async () => {
    const { container } = renderAssets();
    await screen.findByText('AST-0001');
    const ths = container.querySelectorAll('thead th');
    expect(ths.length).toBeGreaterThan(0);
    ths.forEach((th) => expect(th.getAttribute('scope')).toBe('col'));
  });

  it('keyboard Enter on a focused row opens the drawer and Escape restores focus to the row', async () => {
    renderAssets();
    const row = (await screen.findByText('Dell Latitude')).closest('tr') as HTMLElement;
    expect(row.tabIndex).toBe(0);
    row.focus();
    fireEvent.keyDown(row, { key: 'Enter' });
    const dialog = await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(row);
  });

  it('Tab on the last focusable element cycles back to the first (focus trap)', async () => {
    renderAssets();
    fireEvent.click(await screen.findByText('Dell Latitude'));
    const dialog = await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ));
    expect(focusables.length).toBeGreaterThan(1);
    const last = focusables[focusables.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(focusables[0]);
  });

  it('Escape/scrim/X cannot dismiss the drawer while a save is pending, and sibling buttons freeze', async () => {
    mockUpdate.mockReturnValue(new Promise(() => {})); // never settles
    renderAssets();
    fireEvent.click(await screen.findByText('Dell Latitude'));
    const dialog = await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    const saveBtn = await screen.findByRole('button', { name: 'Save changes' });
    fireEvent.submit(saveBtn.closest('form') as HTMLElement);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy());
    expect((screen.getByRole('button', { name: 'Close asset details' }) as HTMLButtonElement).disabled).toBe(true);
    // Sibling controls freeze too, not only the saving button.
    expect((screen.getByRole('button', { name: 'Assign' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Delete asset' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.keyDown(window, { key: 'Escape' });
    const scrim = document.querySelector('.neu-drawer-scrim') as HTMLElement;
    fireEvent.click(scrim);
    expect(screen.getByRole('dialog', { name: /Asset AST-0001/ })).toBe(dialog);
  });

  it('keydown on the inner Open button does not trigger the row handler (inner-button guard)', async () => {
    renderAssets();
    const openBtn = await screen.findByRole('button', { name: 'Open AST-0001' });
    fireEvent.keyDown(openBtn, { key: 'Enter' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(openBtn);
    expect(await screen.findByRole('dialog', { name: /Asset AST-0001/ })).toBeTruthy();
  });

  it('failed drawer save renders an inline role=alert inside the drawer', async () => {
    mockUpdate.mockRejectedValue(new Error('save-boom'));
    renderAssets();
    fireEvent.click(await screen.findByText('Dell Latitude'));
    const dialog = await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    const saveBtn = await screen.findByRole('button', { name: 'Save changes' });
    fireEvent.submit(saveBtn.closest('form') as HTMLElement);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('save-boom');
    expect(dialog.contains(alert)).toBe(true);
  });

  it('delete confirms in a NeuModal (never the drawer stack) and Cancel returns to the drawer', async () => {
    renderAssets();
    fireEvent.click(await screen.findByText('Dell Latitude'));
    await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    fireEvent.click(screen.getByRole('button', { name: 'Delete asset' }));
    const modal = await screen.findByRole('dialog', { name: /Delete AST-0001/ });
    expect(modal.classList.contains('neu-modal')).toBe(true);
    // Mutually exclusive: the drawer is gone while the confirm is open.
    expect(screen.queryByRole('dialog', { name: /Asset AST-0001/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('dialog', { name: /Asset AST-0001/ })).toBeTruthy();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('failed delete renders its error inside the confirm modal and Escape cannot dismiss while pending', async () => {
    mockDelete.mockRejectedValue(new Error('delete-boom'));
    renderAssets();
    fireEvent.click(await screen.findByText('Dell Latitude'));
    await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    fireEvent.click(screen.getByRole('button', { name: 'Delete asset' }));
    const modal = await screen.findByRole('dialog', { name: /Delete AST-0001/ });
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('delete-boom');
    expect(modal.contains(alert)).toBe(true);
    expect(mockDelete.mock.calls[0][0]).toEqual(['as1']);
  });

  it('Escape cannot dismiss the delete modal while the delete is pending', async () => {
    mockDelete.mockReturnValue(new Promise(() => {})); // never settles
    renderAssets();
    fireEvent.click(await screen.findByText('Dell Latitude'));
    await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    fireEvent.click(screen.getByRole('button', { name: 'Delete asset' }));
    const modal = await screen.findByRole('dialog', { name: /Delete AST-0001/ });
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Deleting…' })).toBeTruthy());
    expect((screen.getByRole('button', { name: 'Cancel delete' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: /Delete AST-0001/ })).toBe(modal);
  });

  it('renders a Download anchor per document', async () => {
    mockDocs.mockResolvedValue([{ id: 'd1', asset_id: 'as1', filename: 'invoice.pdf', created_at: '2026-02-01T00:00:00Z' }]);
    renderAssets();
    fireEvent.click(await screen.findByText('Dell Latitude'));
    await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    const link = await screen.findByRole('link', { name: 'Download' });
    expect(link.getAttribute('href')).toContain('/assets/as1/documents/d1/download');
  });
  // A1: bulk select (select-all indeterminate) + bulk status/assign/delete/export.
  it('select-all is indeterminate when partially selected and bulk actions call the bulk APIs', async () => {
    const a2 = { ...ASSET, id: 'as2', asset_tag: 'AST-0002', name: 'HP ProBook' };
    mockList.mockResolvedValue({ items: [ASSET, a2], total: 2 });
    renderAssets();
    await screen.findByText('Dell Latitude');
    const selectAll = screen.getByLabelText('Select all assets') as HTMLInputElement;
    fireEvent.click(screen.getByLabelText('Select AST-0001'));
    // Toggling a row checkbox must not open the drawer.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(selectAll.indeterminate).toBe(true);
    expect(await screen.findByText('1 selected')).toBeTruthy();

    fireEvent.click(selectAll);
    expect(await screen.findByText('2 selected')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Status…' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Update status' }));
    await waitFor(() => expect(mockBulkStatus).toHaveBeenCalledWith(['as1', 'as2'], 'IN_STOCK'));
    await waitFor(() => expect(screen.queryByText('2 selected')).toBeNull());

    fireEvent.click(screen.getByLabelText('Select all assets'));
    fireEvent.click(await screen.findByRole('button', { name: 'Assign…' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Unassign' }));
    await waitFor(() => expect(mockBulkAssign).toHaveBeenCalledWith(['as1', 'as2'], null));
    await waitFor(() => expect(screen.queryByText('2 selected')).toBeNull());

    fireEvent.click(screen.getByLabelText('Select all assets'));
    fireEvent.click(await screen.findByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(mockExport).toHaveBeenCalledWith({ ids: ['as1', 'as2'] }));

    fireEvent.click(await screen.findByRole('button', { name: 'Delete…' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith(['as1', 'as2']));
  });

  // A2: drawer renders lifecycle/moves/claims and create-claim posts.
  it('drawer renders lifecycle, moves and claims, and Log claim posts a new claim', async () => {
    mockLifecycle.mockResolvedValue([
      { id: 'e1', asset_id: 'as1', from_status: 'IN_STOCK', to_status: 'ASSIGNED', actor_id: null, actor_name: null, note: null, created_at: '2026-02-01T00:00:00Z' },
    ]);
    mockMoves.mockResolvedValue([
      { id: 'm1', asset_id: 'as1', from_location_id: null, to_location_id: null, from_location_name: 'HQ', to_location_name: 'Branch', actor_id: null, actor_name: 'Ada', note: 'Moved for repair', created_at: '2026-02-02T00:00:00Z' },
    ]);
    mockClaims.mockResolvedValue([
      { id: 'c1', vendor_id: 'v1', asset_id: 'as1', ticket_id: null, issue: 'Power port dead', outcome: null, replacement: false, created_at: '2026-02-03T00:00:00Z', asset_tag: 'AST-0001', asset_name: 'Dell Latitude', ticket_number: null, vendor_name: 'Dell' },
    ]);
    renderAssets();
    fireEvent.click(await screen.findByText('Dell Latitude'));
    const dialog = await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    expect(await screen.findByText(/IN STOCK → ASSIGNED/)).toBeTruthy();
    expect(dialog.textContent).toContain('Lifecycle History');
    expect(dialog.textContent).toContain('Asset moves');
    expect(dialog.textContent).toContain('HQ → Branch');
    expect(dialog.textContent).toContain('Vendor Claims');
    expect(dialog.textContent).toContain('Power port dead');

    fireEvent.click(screen.getByRole('button', { name: 'Claim vendor' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Dell' }));
    fireEvent.change(screen.getByLabelText('Claim issue'), { target: { value: 'Screen flickers' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log claim' }));
    await waitFor(() => expect(mockCreateClaim).toHaveBeenCalledWith(
      { vendor_id: 'v1', asset_id: 'as1', issue: 'Screen flickers', replacement: false },
    ));
  });

  // A3: spec rows can be edited and removed.
  it('editing a spec value saves the updated specs', async () => {
    renderAssets();
    fireEvent.click(await screen.findByText('Dell Latitude'));
    await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    fireEvent.click(screen.getByRole('button', { name: 'Edit spec RAM' }));
    const valueInput = await screen.findByLabelText('Edit spec value RAM');
    fireEvent.change(valueInput, { target: { value: '32GB' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save spec RAM' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('as1', { specs: { RAM: '32GB' } }));
  });

  it('removing a spec drops the key from the saved specs', async () => {
    renderAssets();
    fireEvent.click(await screen.findByText('Dell Latitude'));
    await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    fireEvent.click(screen.getByRole('button', { name: 'Remove spec RAM' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('as1', { specs: {} }));
  });

  // A4: template CSV download is offered alongside Import (admins only).
  it('renders the Download template CSV button for admins', async () => {
    renderAssets();
    await screen.findByText('AST-0001');
    expect(screen.getByRole('button', { name: /Download template CSV/ })).toBeTruthy();
  });

  it('hides bulk selection, template download and admin drawer controls for non-admins', async () => {
    localStorage.setItem('itms_user', JSON.stringify({ id: 'u2', email: 'e@x.com', name: 'E', role: 'EMPLOYEE', department: 'IT' }));
    renderAssets();
    await screen.findByText('Dell Latitude');
    expect(screen.queryByLabelText('Select all assets')).toBeNull();
    expect(screen.queryByLabelText('Select AST-0001')).toBeNull();
    expect(screen.queryByRole('button', { name: /Download template CSV/ })).toBeNull();

    fireEvent.click(screen.getByText('Dell Latitude'));
    await screen.findByRole('dialog', { name: /Asset AST-0001/ });
    expect(screen.queryByRole('button', { name: 'Delete asset' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove spec RAM' })).toBeNull();
    // Claims list stays visible; only create-claim is admin-gated.
    expect(screen.getByText('Vendor Claims')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Log claim' })).toBeNull();
  });
});
