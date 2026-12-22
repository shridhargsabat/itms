import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CMDB from './CMDB';
import * as api from '@/api/client';

// RTL auto-cleanup is off in this repo — clean up explicitly.
afterEach(() => {
  cleanup();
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

const NODES = [
  { id: 'ci-pg', asset_tag: 'AST-101', name: 'postgres-db-01', category: 'SERVER', status: 'ASSIGNED' },
  { id: 'ci-ng', asset_tag: 'AST-102', name: 'nginx-web-01', category: 'SERVER', status: 'ASSIGNED' },
  { id: 'ci-api', asset_tag: 'AST-103', name: 'app-api-01', category: 'SERVER', status: 'IN_STOCK' },
] as const;

const TOPOLOGY = {
  nodes: [...NODES],
  edges: [{ id: 'e1', parent_asset_id: 'ci-pg', child_asset_id: 'ci-api', relationship_type: 'DEPENDS_ON' }],
};

const IMPACT = { root_asset_id: 'ci-pg', impact_count: 0, impacted: [] };

// Live queries stubbed; everything else stays real.
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getTopology: vi.fn(),
    getImpact: vi.fn(),
  };
});

beforeEach(() => {
  vi.mocked(api.getTopology).mockResolvedValue(TOPOLOGY);
  vi.mocked(api.getImpact).mockResolvedValue(IMPACT);
});

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CMDB />
    </QueryClientProvider>,
  );
}

describe('Task 15 CMDB search and relationships (UI-14)', () => {
  it('configuration items table is searchable', async () => {
    setup();
    expect((await screen.findAllByText('nginx-web-01')).length).toBeGreaterThan(0);
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'postgres' } });
    // Filtered-out rows play a short exit fade before unmounting.
    await waitFor(() => {
      expect(screen.queryByText(/nginx-web/)).not.toBeInTheDocument();
    });
    expect(screen.getAllByText('postgres-db-01').length).toBeGreaterThan(0);
  });

  it('relationship rows show asset names and are clickable', async () => {
    setup();
    const rel = await screen.findByRole('button', { name: /postgres.*depends/i });
    // Row shows asset names + tags for both endpoints.
    expect(within(rel).getByText('postgres-db-01')).toBeInTheDocument();
    expect(within(rel).getByText('AST-101')).toBeInTheDocument();
    expect(within(rel).getByText('app-api-01')).toBeInTheDocument();
    expect(within(rel).getByText('AST-103')).toBeInTheDocument();
    fireEvent.click(rel);
    expect(await screen.findByText(/ci detail/i)).toBeInTheDocument();
    // Clicking selects the referenced CI — the detail panel follows.
    expect(within(screen.getByTestId('ci-detail')).getByText('app-api-01')).toBeInTheDocument();
  });
});

describe('CMDB M9 search landmark', () => {
  it('wraps the CI search box in a search landmark; submit keeps the live filter', async () => {
    setup();
    const box = await screen.findByRole('searchbox', { name: /search configuration items/i });
    const landmark = screen.getByRole('search');
    expect(landmark.tagName).toBe('FORM');
    expect(landmark).toContainElement(box);
    fireEvent.change(box, { target: { value: 'postgres' } });
    fireEvent.submit(landmark);
    expect((box as HTMLInputElement).value).toBe('postgres');
    await waitFor(() => {
      expect(screen.queryByText(/nginx-web/)).not.toBeInTheDocument();
    });
  });
});

describe('CMDB load failures (#280)', () => {
  it('topology failure renders an error panel with Retry, and Retry recovers the CI list', async () => {
    vi.mocked(api.getTopology).mockRejectedValueOnce(new Error('topology unavailable'));
    setup();
    expect(await screen.findByText(/couldn't load configuration items/i)).toBeInTheDocument();
    // The message surfaces in both the CI pane and the Relationships pane.
    expect(screen.getAllByText(/topology unavailable/).length).toBeGreaterThan(0);
    expect(screen.getByText(/couldn't load relationships/i)).toBeInTheDocument();
    // Both panes retry the same topology query; either button recovers both.
    fireEvent.click(screen.getAllByRole('button', { name: /retry/i })[0]);
    expect((await screen.findAllByText('postgres-db-01')).length).toBeGreaterThan(0);
    await waitFor(() => {
      expect(screen.queryByText(/couldn't load configuration items/i)).not.toBeInTheDocument();
    });
  });

  it('impact failure renders an error panel with Retry instead of a blank pane, and Retry recovers', async () => {
    vi.mocked(api.getImpact).mockRejectedValueOnce(new Error('impact unavailable'));
    setup();
    expect(await screen.findByText(/couldn't load impact analysis/i)).toBeInTheDocument();
    expect(screen.getByText(/impact unavailable/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('No downstream impact')).toBeInTheDocument();
  });
});
