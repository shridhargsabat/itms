import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Labels from './Labels';
import * as api from '@/api/client';
import type { Asset, MastersMap } from '@/api/types';

// RTL auto-cleanup is off in this repo — clean up explicitly.
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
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
    getMasters: vi.fn(),
  };
});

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
});

function renderLabels() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <Labels />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Labels M9 search landmark (submit-to-search)', () => {
  it('wraps the search box in a search landmark', async () => {
    renderLabels();
    const box = await screen.findByRole('searchbox', { name: /search assets for labels/i });
    const landmark = screen.getByRole('search');
    expect(landmark.tagName).toBe('FORM');
    expect(landmark).toContainElement(box);
  });

  it('Enter submits and flushes the debounced query immediately (no 300ms wait)', async () => {
    renderLabels();
    await screen.findByText('AST-10014');
    vi.useFakeTimers();
    try {
      const box = screen.getByRole('searchbox', { name: /search assets for labels/i });
      fireEvent.change(box, { target: { value: 'lenovo' } });
      fireEvent.submit(screen.getByRole('search'));
      // Flush microtasks (react-query refetch) without advancing the clock —
      // the 300ms debounce timer must not be needed.
      await vi.advanceTimersByTimeAsync(0);
      expect(api.listAssets).toHaveBeenCalledWith(expect.objectContaining({ search: 'lenovo' }));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Labels list failure (#284)', () => {
  it('renders an error panel with Retry instead of the empty state, and Retry recovers', async () => {
    vi.mocked(api.listAssets).mockRejectedValueOnce(new Error('registry unavailable'));
    renderLabels();
    expect(await screen.findByText(/couldn't load assets/i)).toBeInTheDocument();
    expect(screen.getByText(/registry unavailable/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('AST-10014')).toBeInTheDocument();
  });
});

describe('Labels category options (GL-INV-FE-07, GL-CT-05)', () => {
  it('masters-based categories stay available even when the asset lookup is empty', async () => {
    vi.mocked(api.listAssets).mockResolvedValue({ items: [], total: 0 });
    renderLabels();
    fireEvent.click(await screen.findByRole('button', { name: /all categories/i }));
    expect(await screen.findByRole('option', { name: 'Tablet (Masters)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Laptop (Masters)' })).toBeInTheDocument();
  });

  it('falls back to the seed categories when Masters fails, instead of collapsing to All-only', async () => {
    vi.mocked(api.getMasters).mockRejectedValue(new Error('masters unavailable'));
    vi.mocked(api.listAssets).mockResolvedValue({ items: [], total: 0 });
    renderLabels();
    fireEvent.click(await screen.findByRole('button', { name: /all categories/i }));
    expect(await screen.findByRole('option', { name: 'LAPTOP' })).toBeInTheDocument();
  });
});
