import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Assets from './Assets';
import * as api from '@/api/client';
import type { Asset, MastersMap, UserRecord, Vendor } from '@/api/types';

// RTL auto-cleanup is off in this repo — clean up explicitly.
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

// jsdom lacks ResizeObserver; DataTable's fill-height effect mounts one.
if (!window.ResizeObserver) {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    listAssets: vi.fn(),
    listLocations: vi.fn(),
    listUsers: vi.fn(),
    listVendors: vi.fn(),
    getMasters: vi.fn(),
    exportAssetsCsv: vi.fn(),
    createClaim: vi.fn(),
    getAssetLifecycle: vi.fn(),
    listClaims: vi.fn(),
    listAssetMoves: vi.fn(),
    listAssetDocuments: vi.fn(),
    assignAsset: vi.fn(),
    updateAsset: vi.fn(),
  };
});

function user(overrides: Partial<UserRecord> = {}): UserRecord {
  return {
    id: 'u-priya',
    email: 'priya.sharma@example.com',
    name: 'Priya Sharma',
    role: 'EMPLOYEE',
    department: 'Engineering',
    active: true,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

const PRIYA = user();
const ARJUN = user({ id: 'u-arjun', email: 'arjun.mehta@example.com', name: 'Arjun Mehta' });

const ASSET: Asset = {
  id: 'a-1',
  asset_tag: 'AST-10014',
  name: 'Lenovo IdeaPad',
  category: 'LAPTOP',
  serial_number: 'SN-1',
  status: 'IN_STOCK',
  assigned_to_user_id: null,
  assigned_user_name: null,
  specs: {},
  purchase_date: null,
  warranty_expiry: null,
  unit_cost: null,
  expected_eol: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

beforeEach(() => {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u-admin', email: 'admin@itms.local', name: 'IT Admin', role: 'ADMIN', department: 'IT' }),
  );
  vi.mocked(api.listAssets).mockResolvedValue({ items: [ASSET], total: 1 });
  vi.mocked(api.listLocations).mockResolvedValue([]);
  vi.mocked(api.listVendors).mockResolvedValue([]);
  vi.mocked(api.getAssetLifecycle).mockResolvedValue([]);
  vi.mocked(api.listClaims).mockResolvedValue([]);
  vi.mocked(api.listAssetMoves).mockResolvedValue([]);
  vi.mocked(api.listAssetDocuments).mockResolvedValue([]);
  vi.mocked(api.listUsers).mockResolvedValue({ items: [PRIYA, ARJUN], total: 2 });
  vi.mocked(api.getMasters).mockResolvedValue({
    department: [],
    asset_category: [
      { id: 'c1', family: 'asset_category', code: 'LAPTOP', label: 'Laptop (Masters)', sort_order: 1, active: true, created_at: '' },
      { id: 'c2', family: 'asset_category', code: 'TABLET', label: 'Tablet (Masters)', sort_order: 2, active: true, created_at: '' },
    ],
    ticket_type: [],
    ticket_priority: [],
    ticket_status: [],
  } satisfies MastersMap);
  vi.mocked(api.exportAssetsCsv).mockResolvedValue(undefined);
  vi.mocked(api.createClaim).mockResolvedValue(undefined as never);
});

function renderAssets() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <Assets />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Assets assignment user combobox (task 12)', () => {
  it('assigns assets via searchable user list, not raw user id', async () => {
    renderAssets();
    fireEvent.click(await screen.findByText('AST-10014')); // opens spec modal
    expect(screen.queryByLabelText(/user id/i)).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/user id/i)).not.toBeInTheDocument();
    const combo = await screen.findByRole('combobox', { name: /assign/i });
    fireEvent.click(combo);
    fireEvent.change(combo, { target: { value: 'priya' } });
    expect(await screen.findByText(/priya.*@.*\./i)).toBeInTheDocument();
  });

  it('offers an explicit unassign action', async () => {
    renderAssets();
    fireEvent.click(await screen.findByText('AST-10014')); // opens spec modal
    expect(await screen.findByRole('button', { name: /unassign/i })).toBeInTheDocument();
  });

  it('keeps picker options out of the tab order (active-descendant pattern)', async () => {
    renderAssets();
    fireEvent.click(await screen.findByText('AST-10014')); // opens spec modal
    const combo = await screen.findByRole('combobox', { name: /assign/i });
    fireEvent.focus(combo);
    const options = await screen.findAllByRole('option');
    expect(options.length).toBe(2);
    options.forEach((o) => {
      expect(o.tagName).not.toBe('BUTTON');
      expect(o.tabIndex).toBe(-1);
    });
  });

  it('reopening the picker after selection shows the user list', async () => {
    renderAssets();
    fireEvent.click(await screen.findByText('AST-10014')); // opens spec modal
    const combo = (await screen.findByRole('combobox', { name: /assign/i })) as HTMLInputElement;
    fireEvent.change(combo, { target: { value: 'priya' } });
    fireEvent.mouseDown(await screen.findByRole('option', { name: /priya.*@.*\./i }));
    expect(combo.value).toBe('Priya Sharma (priya.sharma@example.com)');
    fireEvent.blur(combo);
    fireEvent.focus(combo);
    expect(screen.queryByText(/no users match/i)).not.toBeInTheDocument();
    expect(await screen.findAllByRole('option')).toHaveLength(2);
  });

  it('renders the picker list as a measured-fixed native popover above the input', async () => {
    renderAssets();
    fireEvent.click(await screen.findByText('AST-10014')); // opens spec modal
    const combo = await screen.findByRole('combobox', { name: /assign/i });
    fireEvent.focus(combo);
    const list = (await screen.findByRole('listbox', { name: 'Matching users' })) as HTMLElement;
    expect(list.getAttribute('popover')).toBe('auto');
    expect(list.hasAttribute('data-popover-open')).toBe(true);
    expect(list.style.position).toBe('fixed');
    expect(list.style.bottom).not.toBe('');
    expect(combo).toHaveAttribute('aria-expanded', 'true');
  });

  it('native light-dismiss closes the picker without selecting', async () => {
    renderAssets();
    fireEvent.click(await screen.findByText('AST-10014')); // opens spec modal
    const combo = (await screen.findByRole('combobox', { name: /assign/i })) as HTMLInputElement;
    fireEvent.change(combo, { target: { value: 'priya' } });
    const list = (await screen.findByRole('listbox', { name: 'Matching users' })) as HTMLElement;
    // Emulate the browser closing the popover (outside light-dismiss):
    // hidePopover() fires `toggle`, which must sync React state.
    act(() => { list.hidePopover(); });
    expect(screen.queryByRole('listbox', { name: 'Matching users' })).not.toBeInTheDocument();
    expect(combo).toHaveAttribute('aria-expanded', 'false');
    // Nothing selected — the Assign button stays disabled.
    expect(screen.getByRole('button', { name: /^assign$/i })).toBeDisabled();
  });

  it('Escape closes the picker without closing the spec modal', async () => {
    renderAssets();
    fireEvent.click(await screen.findByText('AST-10014')); // opens spec modal
    const combo = await screen.findByRole('combobox', { name: /assign/i });
    fireEvent.focus(combo);
    expect(await screen.findByRole('listbox', { name: 'Matching users' })).toBeInTheDocument();
    fireEvent.keyDown(combo, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Matching users' })).not.toBeInTheDocument();
    expect(combo).toHaveAttribute('aria-expanded', 'false');
    // The spec modal itself stays open (its heading + the table row behind it).
    expect(screen.getAllByText('Lenovo IdeaPad')).toHaveLength(2);
    expect(screen.getByRole('combobox', { name: /assign/i })).toBeInTheDocument();
  });
});

describe('Assets M9 search landmark', () => {
  it('wraps the search box in a search landmark; submit keeps the param-driven filter', async () => {
    renderAssets();
    await screen.findByText('AST-10014');
    const box = screen.getByRole('searchbox', { name: /search assets/i }) as HTMLInputElement;
    const landmark = screen.getByRole('search');
    expect(landmark.tagName).toBe('FORM');
    expect(landmark).toContainElement(box);
    fireEvent.change(box, { target: { value: 'IdeaPad' } });
    fireEvent.submit(landmark);
    expect(box.value).toBe('IdeaPad');
  });
});

describe('Assets list failure (#253)', () => {
  it('renders an error panel with Retry instead of "No assets found", and Retry recovers', async () => {
    vi.mocked(api.listAssets).mockRejectedValueOnce(new Error('registry unavailable'));
    renderAssets();
    expect(await screen.findByText(/couldn't load assets/i)).toBeInTheDocument();
    expect(screen.getByText(/registry unavailable/)).toBeInTheDocument();
    expect(screen.queryByText('No assets found')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('AST-10014')).toBeInTheDocument();
  });
});

// #254 (R3-FE-04): the bulk-assign picker searches users server-side and
// says so when the returned page is only part of the matches (the old
// limit:1000 page was silently clamped to 500 with no search at all).
describe('Assets bulk-assign user search (#254)', () => {
  async function openBulkAssign() {
    renderAssets();
    fireEvent.click(await screen.findByLabelText('Select AST-10014'));
    fireEvent.click(await screen.findByRole('button', { name: /assign…/i }));
    return screen.getByLabelText(/search users/i);
  }

  it('typing searches users on the server and narrows the options', async () => {
    vi.mocked(api.listUsers).mockImplementation((params) =>
      Promise.resolve(
        params?.search === 'arjun'
          ? { items: [ARJUN], total: 1 }
          : { items: [PRIYA, ARJUN], total: 2 },
      ),
    );
    const search = await openBulkAssign();
    fireEvent.change(search, { target: { value: 'arjun' } });
    await waitFor(() => expect(api.listUsers).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 500, search: 'arjun' }),
    ));
    fireEvent.click(screen.getByText(/select user/i));
    expect(await screen.findByRole('option', { name: /arjun mehta/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /priya sharma/i })).not.toBeInTheDocument();
  });

  it('shows an honest cap notice when the page is part of the total', async () => {
    vi.mocked(api.listUsers).mockResolvedValue({ items: [PRIYA], total: 612 });
    await openBulkAssign();
    expect(await screen.findByText(/showing first 1 of 612 users/i)).toBeInTheDocument();
  });

  // #254 round 2: the search is debounced (~300ms, house pattern) so
  // multi-char typing issues ONE server search, not one per keystroke.
  it('debounces bulk-assign search: multi-char typing issues one search call after 300ms', async () => {
    const search = await openBulkAssign();
    vi.mocked(api.listUsers).mockClear();
    vi.useFakeTimers();
    try {
      fireEvent.change(search, { target: { value: 'a' } });
      fireEvent.change(search, { target: { value: 'ar' } });
      fireEvent.change(search, { target: { value: 'arjun' } });
      // Nothing yet — the debounce window has not elapsed.
      expect(vi.mocked(api.listUsers).mock.calls.filter(
        (c) => (c[0] as { search?: string } | undefined)?.search,
      )).toHaveLength(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      const searches = vi.mocked(api.listUsers).mock.calls
        .map((c) => (c[0] as { search?: string } | undefined)?.search)
        .filter(Boolean);
      expect(searches).toEqual(['arjun']);
    } finally {
      vi.useRealTimers();
    }
  });

  // #254 round 2: while the debounced search is still fetching, the
  // empty result set must not flash a false "No users match" message.
  it('does not flash "No users match" while the user search is loading', async () => {
    vi.mocked(api.listUsers).mockImplementation((params) =>
      params?.search === 'zzz'
        ? new Promise(() => {}) // never settles — query stays loading
        : Promise.resolve({ items: [PRIYA, ARJUN], total: 2 }),
    );
    const search = await openBulkAssign();
    vi.useFakeTimers();
    try {
      fireEvent.change(search, { target: { value: 'zzz' } });
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(screen.queryByText(/no users match/i)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('AssetSpecModal stale snapshot (#337)', () => {
  it('second edit opens from the saved asset, not the row snapshot captured at open', async () => {
    const updated: Asset = {
      ...ASSET,
      name: 'Renamed Laptop',
      serial_number: 'SN-NEW',
      specs: { processor: 'i7' },
    };
    vi.mocked(api.updateAsset).mockResolvedValue(updated);
    renderAssets();
    fireEvent.click(await screen.findByText('AST-10014'));
    fireEvent.click(await screen.findByRole('button', { name: /^edit$/i }));
    const nameInput = document.querySelector<HTMLInputElement>('input[name="name"]')!;
    fireEvent.change(nameInput, { target: { value: 'Renamed Laptop' } });
    const serialInput = document.querySelector<HTMLInputElement>('input[name="serial-number"]')!;
    fireEvent.change(serialInput, { target: { value: 'SN-NEW' } });
    fireEvent.submit(nameInput.closest('form')!);
    // Drawer detail now shows the server-returned asset.
    expect(await screen.findByRole('heading', { name: 'Renamed Laptop' })).toBeInTheDocument();
    expect(vi.mocked(api.updateAsset).mock.calls[0][0]).toBe('a-1');
    // Re-opening the editor must seed from the updated asset — the regression
    // was openEdit rebuilding from the stale prop, reverting these fields.
    fireEvent.click(screen.getByRole('button', { name: /^edit$/i }));
    expect(document.querySelector<HTMLInputElement>('input[name="name"]')!.value).toBe('Renamed Laptop');
    expect(document.querySelector<HTMLInputElement>('input[name="serial-number"]')!.value).toBe('SN-NEW');
  });
});

describe('AssetSpecModal status transitions (#289)', () => {
  it('RETIRED asset edit offers only In Stock / Retired (backend can_transition)', async () => {
    vi.mocked(api.listAssets).mockResolvedValue({
      items: [{ ...ASSET, status: 'RETIRED' as Asset['status'] }],
      total: 1,
    });
    renderAssets();
    fireEvent.click(await screen.findByText('AST-10014'));
    fireEvent.click(await screen.findByRole('button', { name: /^edit$/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^retired$/i }));
    const optionNames = screen.getAllByRole('option').map((o) => o.textContent?.trim());
    expect(optionNames).toContain('In Stock');
    expect(optionNames).toContain('Retired');
    expect(optionNames).not.toContain('Assigned');
    expect(optionNames).not.toContain('Maintenance');
  });
});

describe('AssetSpecModal focus trap (#340)', () => {
  const FOCUSABLE =
    'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

  it('moves initial focus inside the dialog and wraps Tab at the edges', async () => {
    renderAssets();
    fireEvent.click(await screen.findByText('AST-10014'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
    expect(items.length).toBeGreaterThan(1);
    items[items.length - 1].focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(items[0]);
    items[0].focus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(items[items.length - 1]);
  });

  it('restores focus to the invoker when the drawer closes', async () => {
    renderAssets();
    await screen.findByText('AST-10014');
    const box = screen.getByRole('searchbox', { name: /search assets/i });
    box.focus();
    expect(document.activeElement).toBe(box);
    fireEvent.click(screen.getByText('AST-10014'));
    await screen.findByRole('dialog');
    fireEvent.keyDown(window, { key: 'Escape' });
    act(() => {});
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(box);
  });
});

describe('Assets CSV export failure + Masters categories (GL-INV-FE-06, GL-CT-05)', () => {
  it('a failed export shows an alert panel instead of failing silently', async () => {
    vi.mocked(api.exportAssetsCsv).mockRejectedValueOnce(new Error('export exploded'));
    renderAssets();
    await screen.findByText('AST-10014');
    fireEvent.click(screen.getByRole('button', { name: /^export$/i }));
    expect(await screen.findByText(/couldn't export assets/i)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('export exploded');
  });

  it('category filter options come from the Masters asset_category lookup', async () => {
    renderAssets();
    await screen.findByText('AST-10014');
    fireEvent.click(await screen.findByRole('button', { name: /all categories/i }));
    expect(await screen.findByRole('option', { name: 'Tablet (Masters)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Laptop (Masters)' })).toBeInTheDocument();
  });
});

describe('AssetSpecModal claim form + spec labels (GL-INV-FE-08, GL-INV-FE-09)', () => {
  const VENDOR: Vendor = {
    id: 'v-1',
    name: 'Acme Support',
    contact_name: null,
    contact_email: null,
    contact_phone: null,
    support_link: null,
    amc_expiry: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };

  it('preselected asset vendor enables Log and submits that vendor', async () => {
    vi.mocked(api.listAssets).mockResolvedValue({ items: [{ ...ASSET, vendor_id: 'v-1' }], total: 1 });
    vi.mocked(api.listVendors).mockResolvedValue([VENDOR]);
    renderAssets();
    fireEvent.click(await screen.findByText('AST-10014'));
    const issue = await screen.findByLabelText(/claim issue/i);
    fireEvent.change(issue, { target: { value: 'Power port dead' } });
    const log = screen.getByRole('button', { name: /^log$/i });
    expect(log).not.toBeDisabled();
    fireEvent.click(log);
    await vi.waitFor(() => expect(vi.mocked(api.createClaim).mock.calls.length).toBe(1));
    expect(vi.mocked(api.createClaim).mock.calls[0][0]).toEqual(
      expect.objectContaining({ vendor_id: 'v-1', issue: 'Power port dead' }),
    );
  });

  it('a failed claim submission surfaces an alert', async () => {
    vi.mocked(api.listAssets).mockResolvedValue({ items: [{ ...ASSET, vendor_id: 'v-1' }], total: 1 });
    vi.mocked(api.listVendors).mockResolvedValue([VENDOR]);
    vi.mocked(api.createClaim).mockRejectedValueOnce(new Error('claim rejected'));
    renderAssets();
    fireEvent.click(await screen.findByText('AST-10014'));
    fireEvent.change(await screen.findByLabelText(/claim issue/i), { target: { value: 'Dead battery' } });
    fireEvent.click(screen.getByRole('button', { name: /^log$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('claim rejected');
  });

  it('spec key/value inputs have accessible names in the edit form', async () => {
    renderAssets();
    fireEvent.click(await screen.findByText('AST-10014'));
    fireEvent.click(await screen.findByRole('button', { name: /^edit$/i }));
    fireEvent.click(screen.getByRole('button', { name: /add specification/i }));
    expect(screen.getByLabelText(/specification key 1/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/specification value 1/i)).toBeInTheDocument();
  });
});
