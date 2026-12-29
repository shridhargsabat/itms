import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import VendorCoverage from './VendorCoverage';
import type { VendorCoverage as VendorCoverageData } from '@/api/types';

// RTL auto-cleanup is off in this repo — clean up explicitly.
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const FULL: VendorCoverageData = {
  vendor_id: 'v-1',
  vendor_name: 'Acme Systems',
  amc_expiry: '2027-03-31',
  total_assets: 9,
  by_category: [
    { category: 'LAPTOP', label: 'Laptop', count: 6 },
    { category: 'MONITOR', label: 'Monitor', count: 3 },
  ],
  by_location: [
    { location_id: 'loc-1', label: 'HQ / Building A', count: 5 },
  ],
  unassigned_location: 4,
  by_department: [
    { department: 'Engineering', count: 5 },
    { department: 'Finance', count: 3 },
  ],
  unassigned_department: 1,
  claims_total: 4,
  claims_replacement: 2,
  active_tickets: 2,
};

const EMPTY: VendorCoverageData = {
  ...FULL,
  amc_expiry: null,
  total_assets: 0,
  by_category: [],
  by_location: [],
  unassigned_location: 0,
  by_department: [],
  unassigned_department: 0,
  claims_total: 0,
  claims_replacement: 0,
  active_tickets: 0,
};

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

function stubFetch(impl: (url: string, call: number) => Promise<Response>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => impl(String(input), fetchMock.mock.calls.length));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function renderCoverage(variant: 'glass' | 'calm' | 'console' | 'neu' = 'glass') {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <VendorCoverage vendorId="v-1" variant={variant} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
});

describe('VendorCoverage', () => {
  it('fetches the coverage endpoint and renders stats, breakdowns, bars, unassigned rows and the footnote', async () => {
    const fetchMock = stubFetch(async () => jsonResponse(200, FULL));
    renderCoverage();

    expect(await screen.findByRole('heading', { name: 'Asset Categories' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Locations' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Departments' })).toBeInTheDocument();

    expect(fetchMock.mock.calls[0][0]).toContain('/api/v1/vendors/v-1/coverage');

    // Header stats (AMC via the shared formatDateOnly, claims label the replacement subset).
    expect(screen.getByText('AMC expiry')).toBeInTheDocument();
    expect(screen.getByText(/2027/)).toBeInTheDocument();
    expect(screen.getByText('Assets')).toBeInTheDocument();
    expect(screen.getByText('Claims')).toBeInTheDocument();
    expect(screen.getByText('4 (2 replacement)')).toBeInTheDocument();
    expect(screen.getByText('Active tickets')).toBeInTheDocument();

    // Breakdown rows with counts.
    expect(screen.getByText('Laptop')).toBeInTheDocument();
    expect(screen.getByText('Monitor')).toBeInTheDocument();
    expect(screen.getByText('HQ / Building A')).toBeInTheDocument();
    expect(screen.getByText('Engineering')).toBeInTheDocument();
    expect(screen.getByText('Finance')).toBeInTheDocument();

    // Unassigned rows only because the counters are > 0.
    expect(screen.getByText('Unassigned location')).toBeInTheDocument();
    expect(screen.getByText('Unassigned (no assignee)')).toBeInTheDocument();

    // Derivation footnote makes the department provenance legible.
    expect(screen.getByText(/Derived from current assets/)).toBeInTheDocument();
    expect(screen.getByText(/not a stored vendor scope/)).toBeInTheDocument();
    expect(screen.getByText(/Department = asset assignee’s department/)).toBeInTheDocument();

    // List semantics + proportional bars (Laptop 6 is the category max →
    // scaleX(1), Monitor 3/6 → scaleX(0.5)); fills are GrowBar transforms
    // now, so the ratio lives in `transform`, not a width %.
    const lists = screen.getAllByRole('list');
    expect(lists).toHaveLength(3);
    const laptopBar = screen.getByText('Laptop').closest('li')?.querySelector('[aria-hidden="true"] > *') as HTMLElement;
    expect(laptopBar.style.transform).toBe('scaleX(1)');
    const monitorBar = screen.getByText('Monitor').closest('li')?.querySelector('[aria-hidden="true"] > *') as HTMLElement;
    expect(monitorBar.style.transform).toBe('scaleX(0.5)');
    const unassignedDeptBar = screen.getByText('Unassigned (no assignee)').closest('li')?.querySelector('[aria-hidden="true"] > *') as HTMLElement;
    expect(unassignedDeptBar.style.transform).toBe('scaleX(0.2)');
  });

  it('hides Unassigned rows when the counters are zero and shows the per-block empty text when no assets are linked', async () => {
    stubFetch(async () => jsonResponse(200, EMPTY));
    renderCoverage();

    expect(await screen.findAllByText('No assets linked to this vendor yet.')).toHaveLength(3);
    expect(screen.queryByText('Unassigned location')).not.toBeInTheDocument();
    expect(screen.queryByText('Unassigned (no assignee)')).not.toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.getByText(/Derived from current assets/)).toBeInTheDocument();
  });

  it('shows an error panel with Retry and recovers', async () => {
    let call = 0;
    stubFetch(async () => {
      call += 1;
      return call === 1 ? jsonResponse(500, { error: 'coverage exploded' }) : jsonResponse(200, FULL);
    });
    renderCoverage();

    expect(await screen.findByText(/Couldn't load vendor coverage/)).toBeInTheDocument();
    expect(screen.getByText(/coverage exploded/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByRole('heading', { name: 'Departments' })).toBeInTheDocument();
    expect(screen.getByText('Engineering')).toBeInTheDocument();
  });

  it('renders Vendor not found on a 404 without a Retry button', async () => {
    stubFetch(async () => jsonResponse(404, { error: 'vendor not found' }));
    renderCoverage();

    expect(await screen.findByText('Vendor not found')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
  });

  it.each(['calm', 'console', 'neu'] as const)('renders the %s variant with the same headings and footnote', async (variant) => {
    stubFetch(async () => jsonResponse(200, FULL));
    renderCoverage(variant);

    expect(await screen.findByRole('heading', { name: 'Departments' })).toBeInTheDocument();
    expect(screen.getByText('Unassigned (no assignee)')).toBeInTheDocument();
    expect(screen.getByText(/Derived from current assets/)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Loading vendor coverage' })).not.toBeInTheDocument();
    });
  });

  it('neu variant uses neu chrome tokens/classes, not glass', async () => {
    stubFetch(async () => jsonResponse(200, FULL));
    const { container } = renderCoverage('neu');

    const heading = await screen.findByRole('heading', { name: 'Departments' });
    expect(heading.getAttribute('style')).toContain('--neu-ink');
    const footnote = screen.getByText(/Derived from current assets/);
    expect(footnote).toHaveClass('neu-mut');
    // Wrap carries the neu top-border token inline (calm/console pattern).
    const wrap = heading.closest('section')?.parentElement?.parentElement as HTMLElement;
    expect(wrap.getAttribute('style')).toContain('--neu-line');
    expect(container.querySelector('.neu-skel')).toBeNull();
    // Bar fill uses the neu accent token.
    const laptopBar = screen.getByText('Laptop').closest('li')?.querySelector('[aria-hidden="true"] > *') as HTMLElement;
    expect(laptopBar.getAttribute('style')).toContain('--neu-accent');
    expect(laptopBar.style.transform).toBe('scaleX(1)');
  });

  it('neu variant uses the neu alert chrome on error', async () => {
    stubFetch(async () => jsonResponse(500, { error: 'coverage exploded' }));
    renderCoverage('neu');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveClass('neu-alert');
    expect(alert).toHaveTextContent(/Couldn't load vendor coverage/);
  });
});
