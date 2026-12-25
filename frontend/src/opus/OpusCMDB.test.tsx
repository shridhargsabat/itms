import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusCMDB from './OpusCMDB';
import type { Topology, ImpactResult } from '@/api/types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
if (!window.ResizeObserver) {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const TOPO: Topology = {
  nodes: [
    { id: 'a1', asset_tag: 'AST-0001', name: 'Core Router', category: 'NETWORK_DEVICE', status: 'ASSIGNED' },
    { id: 'a2', asset_tag: 'AST-0002', name: 'App Server', category: 'SERVER', status: 'IN_STOCK' },
  ],
  edges: [{ id: 'e1', parent_asset_id: 'a1', child_asset_id: 'a2', relationship_type: 'DEPENDS_ON' }],
};
const IMPACT: ImpactResult = {
  root_asset_id: 'a1', impact_count: 1,
  impacted: [{ asset_id: 'a2', asset_tag: 'AST-0002', name: 'App Server', category: 'SERVER', depth: 1 }],
};

const h = vi.hoisted(() => ({ getTopology: vi.fn(), getImpact: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

function renderCmdb() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={['/cmdb']}><OpusCMDB /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  h.getTopology.mockResolvedValue(TOPO);
  h.getImpact.mockImplementation((id: string) => Promise.resolve(id === 'a1' ? IMPACT : { root_asset_id: id, impact_count: 0, impacted: [] }));
});

describe('OpusCMDB', () => {
  it('renders the CI list, auto-selects the first node, and shows downstream impact + CI detail', async () => {
    renderCmdb();
    expect((await screen.findAllByText('Core Router')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('AST-0002').length).toBeGreaterThan(0);
    expect(await screen.findByText('1 impacted')).toBeTruthy();
    expect(screen.getByTestId('ci-detail').textContent).toContain('AST-0001');
    expect(screen.getByText('1 edges')).toBeTruthy();
    await waitFor(() => expect(h.getImpact).toHaveBeenCalledWith('a1'));
  });

  it('clicking a relationship selects the child CI', async () => {
    renderCmdb();
    fireEvent.click(await screen.findByRole('button', { name: /Core Router.*Depends On.*App Server/i }));
    await waitFor(() => expect(h.getImpact).toHaveBeenCalledWith('a2'));
    expect(screen.getByTestId('ci-detail').textContent).toContain('App Server');
  });

  it('keyboard Enter on a row selects it, but keydown from an inner cell does not (guard)', async () => {
    renderCmdb();
    await screen.findAllByText('App Server');
    h.getImpact.mockClear();
    const rows = screen.getAllByRole('row');
    const appRow = rows.find((r) => r.textContent?.includes('AST-0002'));
    expect(appRow).toBeTruthy();
    // Keydown bubbling from a cell (target !== currentTarget) must be ignored.
    const cell = appRow!.querySelector('td') as HTMLElement;
    fireEvent.keyDown(cell, { key: 'Enter' });
    expect(h.getImpact).not.toHaveBeenCalledWith('a2');
    fireEvent.keyDown(appRow!, { key: 'Enter' });
    await waitFor(() => expect(h.getImpact).toHaveBeenCalledWith('a2'));
  });

  it('search narrows the list after the debounce and updates the relationship count', async () => {
    renderCmdb();
    await screen.findAllByText('Core Router');
    fireEvent.change(screen.getByLabelText('Search configuration items'), { target: { value: 'nomatch-xyz' } });
    expect(await screen.findByText(/No configuration items match "nomatch-xyz"/)).toBeTruthy();
    expect(await screen.findByText('No relationships match "nomatch-xyz".')).toBeTruthy();
    expect(screen.getByText('0 of 1 edges')).toBeTruthy();
  });

  it('impact rows render depth-indented', async () => {
    const { container } = renderCmdb();
    await screen.findByText('1 impacted');
    const row = screen.getByText('depth 1').closest('.op-cmdb-impactrow') as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.style.marginLeft).toBe('18px');
    expect(container.querySelector('[data-testid="ci-detail"]')).toBeTruthy();
  });

  it('shows the empty state when topology has no nodes', async () => {
    h.getTopology.mockResolvedValue({ nodes: [], edges: [] });
    renderCmdb();
    expect(await screen.findByText('No configuration items')).toBeTruthy();
    expect(screen.getByText('No relationships')).toBeTruthy();
  });

  it('shows error + Retry when topology fails', async () => {
    h.getTopology.mockRejectedValue(new Error('boom-topo'));
    renderCmdb();
    const alert = await screen.findAllByRole('alert');
    expect(alert[0].textContent).toContain('boom-topo');
    expect(screen.getAllByRole('button', { name: 'Retry' }).length).toBeGreaterThan(0);
  });

  it('impact error panel offers Retry that refetches impact', async () => {
    h.getImpact.mockRejectedValue(new Error('boom-impact'));
    renderCmdb();
    expect(await screen.findByText("Couldn't load impact analysis")).toBeTruthy();
    expect(screen.getByText('boom-impact')).toBeTruthy();
    h.getImpact.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(h.getImpact).toHaveBeenCalledWith('a1'));
  });
});
