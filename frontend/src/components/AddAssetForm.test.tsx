import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import AddAssetForm from './AddAssetForm';
import * as api from '@/api/client';
import type { Asset, MastersMap, UserRecord } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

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
    createAsset: vi.fn(),
    listLocations: vi.fn(),
    listVendors: vi.fn(),
    getMasters: vi.fn(),
    listUsers: vi.fn(),
  };
});

function mastersWith(asset_category: MastersMap['asset_category']): MastersMap {
  return { department: [], asset_category, ticket_type: [], ticket_priority: [], ticket_status: [] };
}

const MASTERS_CATS = mastersWith([
  { id: 'c1', family: 'asset_category', code: 'LAPTOP', label: 'Laptop (Masters)', sort_order: 1, active: true, created_at: '' },
  { id: 'c2', family: 'asset_category', code: 'TABLET', label: 'Tablet (Masters)', sort_order: 2, active: true, created_at: '' },
]);

beforeEach(() => {
  vi.mocked(api.listLocations).mockResolvedValue([]);
  vi.mocked(api.listVendors).mockResolvedValue([]);
  vi.mocked(api.getMasters).mockResolvedValue(MASTERS_CATS);
  vi.mocked(api.createAsset).mockResolvedValue({} as Asset);
  vi.mocked(api.listUsers).mockResolvedValue({ items: [PRIYA, ARJUN], total: 2 });
});

const PRIYA: UserRecord = {
  id: 'u-priya',
  email: 'priya.sharma@example.com',
  name: 'Priya Sharma',
  role: 'AGENT',
  department: 'IT',
  active: true,
  created_at: '',
};
const ARJUN: UserRecord = {
  id: 'u-arjun',
  email: 'arjun.mehta@example.com',
  name: 'Arjun Mehta',
  role: 'EMPLOYEE',
  department: 'HR',
  active: true,
  created_at: '',
};

function renderForm() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AddAssetForm onDone={vi.fn()} />
    </QueryClientProvider>,
  );
}

function setInput(id: string, value: string) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing input #${id}`);
  fireEvent.change(el, { target: { value } });
}

/** Open the DatePicker for `label`, advance to `monthYear` (e.g. "June 2029"),
 *  and click the day with data-date `iso`. */
function pickDate(label: string, monthYear: string, iso: string) {
  fireEvent.click(screen.getByRole('button', { name: label }));
  const dialog = document.querySelector('[role="dialog"]');
  if (!dialog) throw new Error(`date dialog not opened for ${label}`);
  let guard = 0;
  while (!dialog.textContent?.includes(monthYear) && guard < 72) {
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    guard += 1;
  }
  const day = document.querySelector(`[data-date="${iso}"]`);
  if (!day) throw new Error(`day ${iso} not rendered`);
  fireEvent.click(day);
}

describe('AddAssetForm submit validation (FORM-02)', () => {
  it('empty submit shows an inline error, blocks createAsset, and focuses name', async () => {
    renderForm();
    await screen.findByRole('button', { name: /^add asset$/i });
    fireEvent.click(screen.getByRole('button', { name: /^add asset$/i }));

    expect(await screen.findByText('Asset name is required')).toHaveRole('alert');
    expect(api.createAsset).not.toHaveBeenCalled();
    const nameInput = document.getElementById('asset-name')!;
    expect(nameInput).toHaveFocus();
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
  });

  it('spec key/value inputs have accessible names (GL-INV-FE-09)', async () => {
    renderForm();
    await screen.findByRole('button', { name: /^add asset$/i });
    fireEvent.click(screen.getByRole('button', { name: /add specification/i }));
    expect(screen.getByLabelText(/specification key 1/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/specification value 1/i)).toBeInTheDocument();
  });

  it('invalid unit cost shows an inline error and focuses the cost field', async () => {
    renderForm();
    await screen.findByRole('button', { name: /^add asset$/i });
    setInput('asset-name', 'Dell XPS 15');
    setInput('asset-unit-cost', '-5');
    fireEvent.click(screen.getByRole('button', { name: /^add asset$/i }));

    expect(await screen.findByText('Unit cost must be a number of 0 or more')).toBeInTheDocument();
    expect(api.createAsset).not.toHaveBeenCalled();
    expect(document.getElementById('asset-unit-cost')).toHaveFocus();
  });

  it('valid submit sends unit cost, expected EOL and specs via createAsset', async () => {
    renderForm();
    await screen.findByRole('button', { name: /^add asset$/i });
    setInput('asset-name', 'Dell XPS 15');
    setInput('asset-tag', 'IT-0001');
    setInput('asset-unit-cost', '120000');
    pickDate('Expected EOL', 'June 2029', '2029-06-01');
    fireEvent.click(screen.getByRole('button', { name: /add specification/i }));
    fireEvent.change(screen.getByPlaceholderText(/key \(e\.g\. processor\)/i), { target: { value: 'processor' } });
    fireEvent.change(screen.getByPlaceholderText(/value \(e\.g\. intel/i), { target: { value: 'Intel i7' } });
    fireEvent.click(screen.getByRole('button', { name: /^add asset$/i }));

    await waitFor(() => expect(api.createAsset).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createAsset).mock.calls[0][0]).toEqual(
      expect.objectContaining({
        name: 'Dell XPS 15',
        asset_tag: 'IT-0001',
        category: 'LAPTOP',
        unit_cost: 120000,
        expected_eol: '2029-06-01',
        specs: { processor: 'Intel i7' },
      }),
    );
  });
});

describe('AddAssetForm Masters-backed category (FORM-09)', () => {
  it('category options come from Masters asset_category and submit the Masters code', async () => {
    renderForm();
    // Wait for the Masters options to land before asserting the trigger label.
    await screen.findByText('Laptop (Masters)');
    const trigger = screen.getByLabelText(/category/i);
    expect(trigger).toHaveTextContent('Laptop (Masters)');
    // No free-text category input anywhere.
    expect(screen.queryByRole('textbox', { name: /category/i })).not.toBeInTheDocument();

    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('option', { name: 'Tablet (Masters)' }));

    setInput('asset-name', 'iPad Pro');
    fireEvent.click(screen.getByRole('button', { name: /^add asset$/i }));
    await waitFor(() => expect(api.createAsset).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createAsset).mock.calls[0][0]).toEqual(
      expect.objectContaining({ category: 'TABLET' }),
    );
  });

  it('falls back to the static category list when Masters has no asset_category rows', async () => {
    vi.mocked(api.getMasters).mockResolvedValue(mastersWith([]));
    renderForm();
    fireEvent.click(await screen.findByLabelText(/category/i));

    expect(await screen.findByRole('option', { name: 'NETWORK DEVICE' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'NETWORK DEVICE' }));
    setInput('asset-name', 'Core switch');
    fireEvent.click(screen.getByRole('button', { name: /^add asset$/i }));
    await waitFor(() => expect(api.createAsset).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createAsset).mock.calls[0][0]).toEqual(
      expect.objectContaining({ category: 'NETWORK_DEVICE' }),
    );
  });

  it('Create/Edit parity: both flows expose unit cost, expected EOL and the specs editor', () => {
    // Edit flow (AssetSpecModal) must keep exposing the same three fields
    // the create flow submits — read-only parity guard, no edits there.
    const editSrc = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), './AssetSpecModal.tsx'),
      'utf8',
    );
    expect(editSrc).toContain('unit_cost');
    expect(editSrc).toContain('expected_eol');
    expect(editSrc).toMatch(/Specifications/);

    // Create input type must keep accepting all three (backend already does).
    const typesSrc = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../api/types.ts'),
      'utf8',
    );
    const createInput = typesSrc.slice(
      typesSrc.indexOf('interface CreateAssetInput'),
      typesSrc.indexOf('interface CreateAssetInput') + 600,
    );
    expect(createInput).toContain('unit_cost');
    expect(createInput).toContain('expected_eol');
    expect(createInput).toContain('specs');

    // And the create form must keep rendering all three controls.
    renderForm();
    expect(document.getElementById('asset-unit-cost')).toBeInTheDocument();
    expect(document.getElementById('asset-expected-eol')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /add specification/i })).toBeInTheDocument();
  });
});

describe('AddAssetForm ASSIGNED status requires an assignee', () => {
  /** The Status trigger carries the current status label as its name. */
  async function pickStatus(current: RegExp, option: string) {
    fireEvent.click(screen.getByRole('button', { name: current }));
    fireEvent.click(await screen.findByRole('option', { name: option }));
  }

  async function pickPriya() {
    const combo = await screen.findByRole('combobox', { name: /assigned to/i });
    fireEvent.change(combo, { target: { value: 'priya' } });
    fireEvent.mouseDown(await screen.findByRole('option', { name: /priya sharma/i }));
  }

  it('picker is hidden for IN_STOCK and shown (required) for ASSIGNED', async () => {
    renderForm();
    await screen.findByRole('button', { name: /^add asset$/i });
    expect(screen.queryByRole('combobox', { name: /assigned to/i })).not.toBeInTheDocument();

    await pickStatus(/^in stock$/i, 'ASSIGNED');
    const combo = await screen.findByRole('combobox', { name: /assigned to/i });
    expect(combo).toBeInTheDocument();
    expect(combo).toHaveAttribute('aria-required', 'true');
    expect(screen.getByText(/assigned to/i)).toBeInTheDocument();
  });

  it('ASSIGNED submit without a user is blocked with an inline error and focuses the picker', async () => {
    renderForm();
    await screen.findByRole('button', { name: /^add asset$/i });
    setInput('asset-name', 'Dell XPS 15');
    await pickStatus(/^in stock$/i, 'ASSIGNED');

    fireEvent.click(screen.getByRole('button', { name: /^add asset$/i }));
    expect(await screen.findByText('Select a user to assign this asset to')).toHaveRole('alert');
    expect(api.createAsset).not.toHaveBeenCalled();
    const combo = document.getElementById('asset-assigned-to-user')!;
    expect(combo).toHaveFocus();
    expect(combo).toHaveAttribute('aria-invalid', 'true');
    expect(combo).toHaveAttribute('aria-describedby', 'asset-assigned-to-user-error');
  });

  it('choosing a user clears the error; submit then sends assigned_to_user_id', async () => {
    renderForm();
    await screen.findByRole('button', { name: /^add asset$/i });
    setInput('asset-name', 'Dell XPS 15');
    await pickStatus(/^in stock$/i, 'ASSIGNED');

    fireEvent.click(screen.getByRole('button', { name: /^add asset$/i }));
    expect(await screen.findByText('Select a user to assign this asset to')).toBeInTheDocument();

    await pickPriya();
    await waitFor(() =>
      expect(screen.queryByText('Select a user to assign this asset to')).not.toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole('button', { name: /^add asset$/i }));
    await waitFor(() => expect(api.createAsset).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createAsset).mock.calls[0][0]).toEqual(
      expect.objectContaining({ status: 'ASSIGNED', assigned_to_user_id: 'u-priya' }),
    );
  });

  it('switching status away from ASSIGNED clears the selection and payload', async () => {
    renderForm();
    await screen.findByRole('button', { name: /^add asset$/i });
    setInput('asset-name', 'Dell XPS 15');
    await pickStatus(/^in stock$/i, 'ASSIGNED');
    await pickPriya();

    await pickStatus(/^assigned$/i, 'IN STOCK');
    expect(screen.queryByRole('combobox', { name: /assigned to/i })).not.toBeInTheDocument();

    // Back to ASSIGNED: the picker must start empty again.
    await pickStatus(/^in stock$/i, 'ASSIGNED');
    const combo = (await screen.findByRole('combobox', { name: /assigned to/i })) as HTMLInputElement;
    expect(combo.value).toBe('');

    await pickStatus(/^assigned$/i, 'MAINTENANCE');
    fireEvent.click(screen.getByRole('button', { name: /^add asset$/i }));
    await waitFor(() => expect(api.createAsset).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createAsset).mock.calls[0][0]).toEqual(
      expect.objectContaining({ status: 'MAINTENANCE', assigned_to_user_id: null }),
    );
  });

  it('IN_STOCK submit sends no assignee', async () => {
    renderForm();
    await screen.findByRole('button', { name: /^add asset$/i });
    setInput('asset-name', 'Dell XPS 15');

    fireEvent.click(screen.getByRole('button', { name: /^add asset$/i }));
    await waitFor(() => expect(api.createAsset).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createAsset).mock.calls[0][0]).toEqual(
      expect.objectContaining({ status: 'IN_STOCK', assigned_to_user_id: null }),
    );
  });
});
