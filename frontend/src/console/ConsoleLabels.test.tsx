import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConsoleLabels from './ConsoleLabels';
import type { Asset } from '@/api/types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

if (!window.ResizeObserver) {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const A1: Asset = {
  id: 'as1', asset_tag: 'AST-0001', name: 'Dell Latitude', category: 'LAPTOP', serial_number: 'SN-1',
  status: 'ASSIGNED', assigned_to_user_id: null, assigned_user_name: null, specs: {},
  purchase_date: '2026-01-15', warranty_expiry: null, unit_cost: null, expected_eol: null,
  created_at: '2026-01-15T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
};
const A2: Asset = { ...A1, id: 'as2', asset_tag: 'AST-0002', name: 'Old Printer', status: 'RETIRED', serial_number: 'SN-2' };

const h = vi.hoisted(() => ({ listAssets: vi.fn(), getMasters: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    listAssets: (...a: unknown[]) => h.listAssets(...a),
    getMasters: (...a: unknown[]) => h.getMasters(...a),
  };
});

function renderLabels() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter><ConsoleLabels /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  h.listAssets.mockResolvedValue({ items: [A1, A2], total: 2 });
  h.getMasters.mockResolvedValue({
    asset_category: [{ id: 'c1', family: 'asset_category', code: 'LAPTOP', label: 'Laptop', sort_order: 1, active: true, created_at: '' }],
    location: [], status: [], department: [],
  });
  vi.spyOn(window, 'print').mockImplementation(() => {});
});

describe('ConsoleLabels', () => {
  it('renders asset rows; RETIRED rows are not selectable', async () => {
    const { container } = renderLabels();
    expect(await screen.findByText('AST-0001')).toBeTruthy();
    expect(screen.getByText('Old Printer')).toBeTruthy();
    expect((screen.getByLabelText('Select AST-0001') as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByLabelText('Select AST-0002') as HTMLInputElement).disabled).toBe(true);
    container.querySelectorAll('thead th').forEach((th) => expect(th.getAttribute('scope')).toBe('col'));
  });

  it('selecting rows enables batch print with the selected count and opens the printer modal + print sheet', async () => {
    renderLabels();
    await screen.findByText('AST-0001');
    const printBtn = screen.getByRole('button', { name: /Print labels/ });
    expect((printBtn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Select AST-0001'));
    expect(screen.getByRole('button', { name: 'Print labels (1)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Print labels (1)' }));
    const dialog = await screen.findByRole('dialog', { name: /Print labels — 1 assets/ });
    expect(dialog.textContent).toContain('Generating QR labels…');
    // The hidden print-area sheet carries the label card for printing.
    await waitFor(() => expect(document.querySelector('.print-area')).toBeTruthy());
    expect(document.querySelector('.print-area')?.textContent).toContain('AST-0001');
  });

  it('select-all on the page selects only selectable rows', async () => {
    renderLabels();
    await screen.findByText('AST-0001');
    fireEvent.click(screen.getByLabelText('Select all assets on this page'));
    expect((screen.getByLabelText('Select AST-0001') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Select AST-0002') as HTMLInputElement).checked).toBe(false);
    expect(screen.getByRole('button', { name: 'Print labels (1)' })).toBeTruthy();
  });

  it('single-row print button opens the printer modal for that asset', async () => {
    renderLabels();
    fireEvent.click(await screen.findByRole('button', { name: 'Print label for AST-0001' }));
    const dialog = await screen.findByRole('dialog', { name: /Print label — AST-0001/ });
    expect(dialog.textContent).toContain('Generating QR label…');
  });

  it('shows the empty state when nothing matches', async () => {
    h.listAssets.mockResolvedValue({ items: [], total: 0 });
    renderLabels();
    expect(await screen.findByText('No assets match')).toBeTruthy();
  });

  it('shows error + Retry when the asset list fails', async () => {
    h.listAssets.mockRejectedValue(new Error('boom-labels'));
    renderLabels();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('boom-labels');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});
