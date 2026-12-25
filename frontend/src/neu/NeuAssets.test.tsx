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
  location_name: 'HQ / Floor 2', vendor_name: 'Dell',
};

const { mockList, mockUpdate, mockDocs, mockDelete, mockUsers } = vi.hoisted(() => ({ mockList: vi.fn(), mockUpdate: vi.fn(), mockDocs: vi.fn(), mockDelete: vi.fn(), mockUsers: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    listAssets: (...a: unknown[]) => mockList(...a),
    updateAsset: (...a: unknown[]) => mockUpdate(...a),
    bulkDeleteAssets: (...a: unknown[]) => mockDelete(...a),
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
});
