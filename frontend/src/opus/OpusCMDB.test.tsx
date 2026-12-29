import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusCMDB from './OpusCMDB';
import { setMotionMode } from '@/motion/testing';
import type { AuthUser, Role, Topology, ImpactResult } from '@/api/types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); setMotionMode('off'); });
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

const h = vi.hoisted(() => ({
  getTopology: vi.fn(), getImpact: vi.fn(), getRoles: vi.fn(), getCachedUser: vi.fn(),
  createCiRelationship: vi.fn(), deleteCiRelationship: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

function renderCmdb() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={['/cmdb']}><OpusCMDB /></MemoryRouter></QueryClientProvider>);
  return { ...utils, qc };
}

const STAFF_USER: AuthUser = { id: 'u1', email: 'staff@itms.local', name: 'Staff User', role: 'AGENT', department: 'IT' };
const ADMIN_USER: AuthUser = { id: 'u2', email: 'admin@itms.local', name: 'Admin User', role: 'ADMIN', department: 'IT' };
const STAFF_ROLE: Role = { code: 'AGENT', name: 'IT Support Engineer', description: '', tier: 'staff', is_system: true, active: true, user_count: 1 };
const ADMIN_ROLE: Role = { code: 'ADMIN', name: 'Administrator', description: '', tier: 'admin', is_system: true, active: true, user_count: 1 };

function setAdmin() {
  h.getCachedUser.mockReturnValue(ADMIN_USER);
  h.getRoles.mockResolvedValue([ADMIN_ROLE]);
}

async function openLinkDialog() {
  setAdmin();
  renderCmdb();
  fireEvent.click(await screen.findByRole('button', { name: 'Link' }));
  return screen.findByRole('dialog', { name: 'Link configuration item' });
}

async function pickOtherCi(dialog: HTMLElement, optionName: RegExp) {
  fireEvent.click(within(dialog).getByRole('button', { name: 'Other configuration item' }));
  fireEvent.click(await screen.findByRole('option', { name: optionName }));
}

beforeEach(() => {
  h.getTopology.mockResolvedValue(TOPO);
  h.getImpact.mockImplementation((id: string) => Promise.resolve(id === 'a1' ? IMPACT : { root_asset_id: id, impact_count: 0, impacted: [] }));
  h.getCachedUser.mockReturnValue(STAFF_USER);
  h.getRoles.mockResolvedValue([STAFF_ROLE]);
  h.createCiRelationship.mockResolvedValue({ id: 'e2', parent_asset_id: 'a1', child_asset_id: 'a2', relationship_type: 'DEPENDS_ON', created_at: '2026-12-26T00:00:00Z' });
  h.deleteCiRelationship.mockResolvedValue(undefined);
});

describe('OpusCMDB', () => {
  it('renders the CI list, auto-selects the first node, and shows downstream impact in one merged header', async () => {
    renderCmdb();
    expect((await screen.findAllByText('Core Router')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('AST-0002').length).toBeGreaterThan(0);
    expect(await screen.findByText('1 impacted')).toBeTruthy();
    expect(screen.getByTestId('ci-detail').textContent).toContain('AST-0001');
    // Audit #26: identity appears once in the side panel (no second
    // "CI Detail" card), and no engineering "edges"/"CI" copy leaks out.
    const detail = screen.getByTestId('ci-detail');
    expect(within(detail).getAllByText('Core Router')).toHaveLength(1);
    expect(within(detail).getAllByText('AST-0001')).toHaveLength(1);
    expect(screen.queryByText('CI Detail')).toBeNull();
    expect(screen.queryByText(/\bedges\b/)).toBeNull();
    expect(screen.getByText('1 connection')).toBeTruthy();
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
    expect(screen.getByText('Try a different search.')).toBeTruthy();
    // No-match search blanks the detail pane (no stale AST-0001 beside an empty list).
    expect(screen.queryByTestId('ci-detail')).toBeNull();
    expect(await screen.findByText('No relationships match "nomatch-xyz".')).toBeTruthy();
    expect(screen.getByText('0 of 1 connection')).toBeTruthy();
  });

  it('impact rows render depth-indented', async () => {
    const { container } = renderCmdb();
    await screen.findByText('1 impacted');
    const row = screen.getByText('depth 1').closest('.op-cmdb-impactrow') as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.style.marginLeft).toBe('18px');
    expect(container.querySelector('[data-testid="ci-detail"]')).toBeTruthy();
  });

  it('says "No connections" (not "0 edges") when nothing is linked, with identity shown once', async () => {
    h.getTopology.mockResolvedValue({ nodes: TOPO.nodes, edges: [] });
    renderCmdb();
    expect(await screen.findByText('No connections')).toBeTruthy();
    expect(screen.queryByText(/\bedges\b/)).toBeNull();
    const detail = await screen.findByTestId('ci-detail');
    expect(within(detail).getAllByText('Core Router')).toHaveLength(1);
    expect(within(detail).getAllByText('AST-0001')).toHaveLength(1);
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

  // ── A1 link/unlink (admin only) ──────────────────────────────────────────

  it('non-admin sees no Link or Unlink controls (read-only view unchanged)', async () => {
    renderCmdb();
    await screen.findAllByText('Core Router');
    expect(screen.queryByRole('button', { name: 'Link' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Unlink relationship/ })).toBeNull();
  });

  it('admin sees Link beside the identity and per-row Unlink', async () => {
    setAdmin();
    renderCmdb();
    expect(await screen.findByRole('button', { name: 'Link' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Unlink relationship between Core Router and App Server/ })).toBeTruthy();
  });

  it('successful link: picker excludes self, no native select/date, closes + toasts + refetches topology', async () => {
    const dialog = await openLinkDialog();
    expect(dialog.querySelector('select')).toBeNull();
    expect(dialog.querySelector('input[type="date"]')).toBeNull();
    // Picker excludes the selected CI (a1 Core Router), offers a2.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Other configuration item' }));
    expect(await screen.findByRole('option', { name: /App Server/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Core Router/ })).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: /App Server/ }));
    const topoCallsBefore = h.getTopology.mock.calls.length;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(h.createCiRelationship).toHaveBeenCalledWith({
      parent_asset_id: 'a1', child_asset_id: 'a2', relationship_type: 'DEPENDS_ON',
    }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Link configuration item' })).toBeNull());
    expect(await screen.findByText('Configuration item linked')).toBeTruthy();
    await waitFor(() => expect(h.getTopology.mock.calls.length).toBeGreaterThan(topoCallsBefore));
    await waitFor(() => expect(h.getImpact.mock.calls.length).toBeGreaterThan(0));
  });

  it('"depended on by" direction makes the picked CI the parent', async () => {
    const dialog = await openLinkDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'This configuration item is depended on by' }));
    await pickOtherCi(dialog, /App Server/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(h.createCiRelationship).toHaveBeenCalledWith({
      parent_asset_id: 'a2', child_asset_id: 'a1', relationship_type: 'DEPENDS_ON',
    }));
  });

  it('409 conflict message is shown inline and the dialog stays open', async () => {
    h.createCiRelationship.mockRejectedValue(new Error('relationship already exists'));
    const dialog = await openLinkDialog();
    await pickOtherCi(dialog, /App Server/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
    expect(await within(dialog).findByText('relationship already exists')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Link configuration item' })).toBeTruthy();
  });

  it('cycle 422 message is shown inline', async () => {
    h.createCiRelationship.mockRejectedValue(new Error('relationship would create a cycle'));
    const dialog = await openLinkDialog();
    await pickOtherCi(dialog, /App Server/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
    expect(await within(dialog).findByText('relationship would create a cycle')).toBeTruthy();
  });

  it('bad custom relationship_type is validated client-side and never submitted', async () => {
    const dialog = await openLinkDialog();
    await pickOtherCi(dialog, /App Server/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Custom…' }));
    fireEvent.change(within(dialog).getByLabelText('Custom relationship type'), { target: { value: 'bad-type!' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
    expect(await within(dialog).findByText(/uppercase letters, digits, and underscores/)).toBeTruthy();
    expect(h.createCiRelationship).not.toHaveBeenCalled();
  });

  it('valid custom relationship_type is submitted verbatim', async () => {
    const dialog = await openLinkDialog();
    await pickOtherCi(dialog, /App Server/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Custom…' }));
    fireEvent.change(within(dialog).getByLabelText('Custom relationship type'), { target: { value: 'HOSTS' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(h.createCiRelationship).toHaveBeenCalledWith({
      parent_asset_id: 'a1', child_asset_id: 'a2', relationship_type: 'HOSTS',
    }));
  });

  it('submitting without picking another CI shows a form error and does not call the API', async () => {
    const dialog = await openLinkDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
    expect(await within(dialog).findByText('Pick another configuration item to link to.')).toBeTruthy();
    expect(h.createCiRelationship).not.toHaveBeenCalled();
  });

  it('unlink is a two-step confirm: Cancel does nothing (focus returns), Confirm deletes + toasts', async () => {
    setAdmin();
    renderCmdb();
    const unlinkBtn = await screen.findByRole('button', { name: /Unlink relationship between Core Router and App Server/ });
    fireEvent.click(unlinkBtn);
    expect(await screen.findByText('Remove link?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(h.deleteCiRelationship).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('Remove link?')).toBeNull());
    await waitFor(() => expect(document.activeElement?.id).toBe('unlink-e1'));
    // Second time through: Confirm actually deletes. (Re-query: the button
    // remounted when the confirm row collapsed.)
    fireEvent.click(screen.getByRole('button', { name: /Unlink relationship between Core Router and App Server/ }));
    expect(await screen.findByText('Remove link?')).toBeTruthy();
    const topoCallsBefore = h.getTopology.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(h.deleteCiRelationship).toHaveBeenCalledWith('e1'));
    expect(await screen.findByText('Configuration item unlinked')).toBeTruthy();
    await waitFor(() => expect(h.getTopology.mock.calls.length).toBeGreaterThan(topoCallsBefore));
  });

  it('C11: impact list cascades by depth in full mode (depth order, ≤12 animated)', async () => {
    setMotionMode('full');
    const deep = Array.from({ length: 15 }, (_, i) => ({
      asset_id: `x${i}`, asset_tag: `AST-X${i}`, name: `Node ${i}`, category: 'SERVER', depth: (i % 3) + 1,
    }));
    h.getImpact.mockResolvedValue({ root_asset_id: 'a1', impact_count: 15, impacted: deep } as ImpactResult);
    renderCmdb();
    await screen.findByText('15 impacted');
    const rows = [...document.querySelectorAll('.op-cmdb-impactrow')];
    expect(rows).toHaveLength(15);
    // Depth-ordered cascade: depths read 1…1, 2…2, 3…3 down the list.
    const depths = rows.map((r) => r.getAttribute('data-mo-depth'));
    expect(depths).toEqual([...Array(5).fill('1'), ...Array(5).fill('2'), ...Array(5).fill('3')]);
    // Capped: only the first 12 rows take the stagger entrance.
    expect(rows.filter((r) => r.hasAttribute('data-mo-item'))).toHaveLength(12);
  });

  it('C11: reduced motion renders the impact list plainly with all rows present', async () => {
    setMotionMode('reduced');
    renderCmdb();
    expect(await screen.findByText('1 impacted')).toBeTruthy();
    await waitFor(() => expect(document.querySelector('.op-cmdb-impactrow')).toBeTruthy());
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    expect(document.querySelector('.op-cmdb-impactrow')?.getAttribute('data-mo-depth')).toBe('1');
  });
});
