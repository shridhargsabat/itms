import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusLabels from './OpusLabels';
import type { Asset } from '@/api/types';
import { setMotionMode } from '@/motion/testing';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  setMotionMode('off');
});

if (!window.ResizeObserver) {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const makeAsset = (n: number, over: Partial<Asset> = {}): Asset => ({
  id: `as${n}`, asset_tag: `AST-${String(n).padStart(4, '0')}`, name: `Asset ${n}`, category: 'LAPTOP', serial_number: `SN-${n}`,
  status: 'ASSIGNED', assigned_to_user_id: null, assigned_user_name: null, specs: {},
  purchase_date: '2026-01-15', warranty_expiry: null, unit_cost: null, expected_eol: null,
  created_at: '2026-01-15T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
  ...over,
});

const A1 = makeAsset(1, { name: 'Dell Latitude', serial_number: 'SN-1' });
const A2 = makeAsset(2, { name: 'Old Printer', status: 'RETIRED', serial_number: 'SN-2' });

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
  return render(<QueryClientProvider client={qc}><MemoryRouter><OpusLabels /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  h.listAssets.mockResolvedValue({ items: [A1, A2], total: 2 });
  h.getMasters.mockResolvedValue({
    asset_category: [{ id: 'c1', family: 'asset_category', code: 'LAPTOP', label: 'Laptop', sort_order: 1, active: true, created_at: '' }],
    location: [], status: [], department: [],
  });
  vi.spyOn(window, 'print').mockImplementation(() => {});
});

describe('OpusLabels', () => {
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
    const dialog = await screen.findByRole('dialog', { name: /Print labels — 1 asset/ });
    expect(dialog.textContent).toContain('Generating QR labels…');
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

  it('select-all checkbox is indeterminate when only part of the page is selected (audit #13)', async () => {
    const a3 = makeAsset(3, { name: 'Third Asset' });
    h.listAssets.mockResolvedValue({ items: [A1, a3], total: 2 });
    renderLabels();
    await screen.findByText('AST-0001');
    const head = screen.getByLabelText('Select all assets on this page') as HTMLInputElement;
    expect(head.indeterminate).toBe(false);
    fireEvent.click(screen.getByLabelText('Select AST-0001'));
    expect(head.indeterminate).toBe(true);
    expect(head.checked).toBe(false);
    fireEvent.click(screen.getByLabelText('Select AST-0003'));
    expect(head.indeterminate).toBe(false);
    expect(head.checked).toBe(true);
  });

  it('single-row print button opens the printer modal for that asset', async () => {
    renderLabels();
    fireEvent.click(await screen.findByRole('button', { name: 'Print label for AST-0001' }));
    const dialog = await screen.findByRole('dialog', { name: /Print label — AST-0001/ });
    expect(dialog.textContent).toContain('Generating QR label…');
  });

  it('print stage advances processing → printing → complete via the stage timers', async () => {
    renderLabels();
    fireEvent.click(await screen.findByRole('button', { name: 'Print label for AST-0001' }));
    const dialog = await screen.findByRole('dialog', { name: /Print label — AST-0001/ });
    expect(dialog.textContent).toContain('Generating QR label…');
    await waitFor(() => expect(dialog.textContent).toContain('Printing label…'), { timeout: 5000 });
    await waitFor(() => expect(dialog.textContent).toContain('Label printed'), { timeout: 5000 });
  });

  it('selection count includes off-page rows (select page 1, page to 2)', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => makeAsset(i + 1));
    h.listAssets.mockResolvedValue({ items: rows, total: 25 });
    renderLabels();
    await screen.findByText('AST-0001');
    fireEvent.click(screen.getByLabelText('Select all assets on this page'));
    expect(screen.getByRole('button', { name: 'Print labels (20)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(screen.getByText(/25 assets · 20 selected/)).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Print labels (20)' })).toBeTruthy();
  });

  it('batch print sheet contains every selected asset beyond the 12-row preview cap', async () => {
    const rows = Array.from({ length: 13 }, (_, i) => makeAsset(i + 1));
    h.listAssets.mockResolvedValue({ items: rows, total: 13 });
    renderLabels();
    await screen.findByText('AST-0001');
    fireEvent.click(screen.getByLabelText('Select all assets on this page'));
    fireEvent.click(screen.getByRole('button', { name: 'Print labels (13)' }));
    await screen.findByRole('dialog', { name: /Print labels — 13 assets/ });
    await waitFor(() => expect(document.querySelector('.print-area')).toBeTruthy());
    expect(document.querySelector('.print-area')?.textContent).toContain('AST-0013');
    // Preview inside the modal is capped with the "and N more" overflow line.
    const dialog = screen.getByRole('dialog', { name: /Print labels — 13 assets/ });
    expect(dialog.textContent).toContain('… and 1 more');
  });

  it('Start audit run writes the exact targets shape, clears the old run, and excludes RETIRED', async () => {
    localStorage.setItem('itms-audit-run', JSON.stringify({ startedAt: 'x', found: [] }));
    renderLabels();
    await screen.findByText('AST-0001');
    fireEvent.click(screen.getByLabelText('Select all assets on this page'));
    fireEvent.click(screen.getByRole('button', { name: /Start audit run/ }));
    const targets = JSON.parse(localStorage.getItem('itms-audit-targets') ?? 'null');
    expect(targets).toEqual([{ id: 'as1', tag: 'AST-0001', name: 'Dell Latitude' }]);
    expect(localStorage.getItem('itms-audit-run')).toBeNull();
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

  it('C10: full mode cascades only the first 12 page rows', async () => {
    setMotionMode('full');
    h.listAssets.mockResolvedValue({
      items: Array.from({ length: 15 }, (_, i) => makeAsset(i + 1)),
      total: 15,
    });
    renderLabels();
    expect(await screen.findByText('AST-0001')).toBeTruthy();
    const rows = document.querySelectorAll('.op-lab-tbl tbody tr');
    expect(rows).toHaveLength(15);
    rows.forEach((r, i) => {
      if (i < 12) expect(r).toHaveAttribute('data-mo-item');
      else expect(r).not.toHaveAttribute('data-mo-item');
    });
  });

  it('C10: reduced mode renders rows plainly with no cascade (LabelPrinter untouched)', async () => {
    setMotionMode('reduced');
    renderLabels();
    expect(await screen.findByText('AST-0001')).toBeTruthy();
    expect(screen.getByText('Old Printer')).toBeTruthy();
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
  });
});
