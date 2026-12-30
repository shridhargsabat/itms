import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusMasters from './OpusMasters';
import { setMotionMode } from '@/motion/testing';
import type { LookupOption, UserRecord } from '@/api/types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); setMotionMode('off'); });
if (!window.ResizeObserver) {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const USER: UserRecord = { id: 'u2', email: 'ada@x.com', name: 'Ada Lovelace', role: 'AGENT', department: 'ENG', active: true, created_at: '' };
const SEED_ADMIN: UserRecord = { id: 'u1', email: 'admin@itms.local', name: 'Admin', role: 'ADMIN', department: 'IT', active: true, created_at: '' };
const DEPT: LookupOption = { id: 'd1', family: 'department', code: 'ENG', label: 'Engineering', sort_order: 1, active: true, created_at: '' };

const h = vi.hoisted(() => ({
  getMasters: vi.fn(), listUsers: vi.fn(), createUser: vi.fn(), updateUser: vi.fn(),
  getRoles: vi.fn(), createRole: vi.fn(), updateRole: vi.fn(), deleteRole: vi.fn(),
  createMasterOption: vi.fn(), updateMasterOption: vi.fn(), deleteMasterOption: vi.fn(),
  listVendors: vi.fn(), getVendorCoverage: vi.fn(), listLocations: vi.fn(), listTemplates: vi.fn(),
  createVendor: vi.fn(), updateVendor: vi.fn(), deleteVendor: vi.fn(),
  createLocation: vi.fn(), updateLocation: vi.fn(), deleteLocation: vi.fn(), listLocationAssets: vi.fn(),
  createTemplate: vi.fn(), updateTemplate: vi.fn(), deleteTemplate: vi.fn(),
  listClaims: vi.fn(), createClaim: vi.fn(), deleteClaim: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

function setRole(role: string) {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'admin@itms.local', name: 'A', role, department: 'IT' }));
}
function renderMasters() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={['/masters']}><OpusMasters /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  setRole('ADMIN');
  h.getMasters.mockResolvedValue({ department: [DEPT], asset_category: [], ticket_type: [], ticket_priority: [], ticket_status: [] });
  h.listUsers.mockResolvedValue({ items: [SEED_ADMIN, USER], total: 2 });
  h.createUser.mockResolvedValue(USER);
  h.updateUser.mockResolvedValue(USER);
  h.getRoles.mockResolvedValue([
    { code: 'ADMIN', name: 'Administrator', description: '', tier: 'admin', active: true, is_system: true, user_count: 1 },
    { code: 'AGENT', name: 'IT Support Engineer', description: '', tier: 'staff', active: true, is_system: true, user_count: 2 },
    { code: 'EMPLOYEE', name: 'Employee', description: '', tier: 'requester', active: true, is_system: true, user_count: 3 },
  ]);
  h.createRole.mockResolvedValue({});
  h.updateRole.mockResolvedValue({});
  h.deleteRole.mockResolvedValue(undefined);
  h.createMasterOption.mockResolvedValue(DEPT);
  h.updateMasterOption.mockResolvedValue(DEPT);
  h.deleteMasterOption.mockResolvedValue(undefined);
  h.listVendors.mockResolvedValue([]);
  h.getVendorCoverage.mockResolvedValue({
    vendor_id: 'v-1', vendor_name: 'Acme Systems', amc_expiry: '2027-03-31', total_assets: 5,
    by_category: [{ category: 'LAPTOP', label: 'Laptop', count: 5 }], by_location: [], unassigned_location: 0,
    by_department: [{ department: 'Engineering', count: 4 }], unassigned_department: 1,
    claims_total: 1, claims_replacement: 0, active_tickets: 0,
  });
  h.listLocations.mockResolvedValue([]);
  h.listTemplates.mockResolvedValue([]);
  h.listLocationAssets.mockResolvedValue([]);
  h.listClaims.mockResolvedValue([]);
});

describe('OpusMasters (admin)', () => {
  it('renders users from the API with the seed-admin disable guard', async () => {
    renderMasters();
    expect(await screen.findByText('Ada Lovelace')).toBeTruthy();
    expect(screen.getByText('ada@x.com')).toBeTruthy();
    const seedDisable = screen.getByRole('button', { name: 'Disable Admin' }) as HTMLButtonElement;
    expect(seedDisable.disabled).toBe(true);
  });

  it('creates a user through the OpusModal with the glass payload', async () => {
    renderMasters();
    fireEvent.click(await screen.findByRole('button', { name: /New User/ }));
    await screen.findByRole('dialog', { name: 'New User' });
    fireEvent.change(screen.getByLabelText(/Full name/), { target: { value: 'Grace Hopper' } });
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'grace@x.com' } });
    fireEvent.change(screen.getByLabelText(/Password/), { target: { value: 'password1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create user' }));
    await waitFor(() => expect(h.createUser).toHaveBeenCalled());
    const arg = h.createUser.mock.calls[0][0];
    expect(arg.name).toBe('Grace Hopper');
    expect(arg.email).toBe('grace@x.com');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New User' })).toBeNull());
  });

  it('empty user submit shows inline validation, no API call', async () => {
    renderMasters();
    fireEvent.click(await screen.findByRole('button', { name: /New User/ }));
    await screen.findByRole('dialog', { name: 'New User' });
    fireEvent.click(screen.getByRole('button', { name: 'Create user' }));
    expect(await screen.findByText('Full name is required')).toBeTruthy();
    expect(h.createUser).not.toHaveBeenCalled();
  });

  it('Escape cannot dismiss the user modal while the create mutation is pending', async () => {
    h.createUser.mockReturnValue(new Promise(() => {}));
    renderMasters();
    fireEvent.click(await screen.findByRole('button', { name: /New User/ }));
    await screen.findByRole('dialog', { name: 'New User' });
    fireEvent.change(screen.getByLabelText(/Full name/), { target: { value: 'Grace' } });
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'g@x.com' } });
    fireEvent.change(screen.getByLabelText(/Password/), { target: { value: 'password1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create user' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy());
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(document.querySelector('.op-modal-scrim') as HTMLElement);
    expect(screen.getByRole('dialog', { name: 'New User' })).toBeTruthy();
  });

  it('lookup family: edits a label, saves via updateMasterOption, and adds an option', async () => {
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Departments/ }));
    const labelInput = await screen.findByLabelText('Label for ENG') as HTMLInputElement;
    fireEvent.change(labelInput, { target: { value: 'Engineering & Ops' } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(h.updateMasterOption).toHaveBeenCalled());
    expect(h.updateMasterOption.mock.calls[0][0]).toBe('d1');
    expect(h.updateMasterOption.mock.calls[0][1]).toMatchObject({ label: 'Engineering & Ops' });

    fireEvent.change(screen.getByLabelText('New label'), { target: { value: 'Finance' } });
    fireEvent.change(screen.getByLabelText(/^Code/), { target: { value: 'fin' } });
    fireEvent.click(screen.getByRole('button', { name: /Add option/ }));
    await waitFor(() => expect(h.createMasterOption).toHaveBeenCalled());
    expect(h.createMasterOption.mock.calls[0][0]).toMatchObject({ family: 'department', code: 'FIN', label: 'Finance' });
  });

  it('lookup active toggle calls updateMasterOption with flipped active', async () => {
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Departments/ }));
    fireEvent.click(await screen.findByRole('switch', { name: 'Deactivate' }));
    await waitFor(() => expect(h.updateMasterOption).toHaveBeenCalled());
    expect(h.updateMasterOption.mock.calls[0][1]).toEqual({ active: false });
  });

  it('delete needs the two-step inline confirm (no window.confirm)', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Departments/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Engineering' }));
    expect(h.deleteMasterOption).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Sure?' }));
    await waitFor(() => expect(h.deleteMasterOption).toHaveBeenCalledWith('d1'));
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('shows the empty state when no users match', async () => {
    h.listUsers.mockResolvedValue({ items: [], total: 0 });
    renderMasters();
    expect(await screen.findByText('No users match the filters.')).toBeTruthy();
  });

  it('shows error + Retry when users fail to load', async () => {
    h.listUsers.mockRejectedValue(new Error('boom-users'));
    renderMasters();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('boom-users');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('vendors tab empty state', async () => {
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Vendors/ }));
    expect(await screen.findByText('No vendors yet')).toBeTruthy();
  });

  // #274 (R3-FE-23): claim form validates at submit with a FieldError —
  // no native `required` bubble, no silently-disabled submit button.
  it('claim form: empty submit shows a focused FieldError, createClaim untouched', async () => {
    h.listVendors.mockResolvedValue([
      {
        id: 'v-1', name: 'Acme Systems', contact_name: null, contact_email: null, contact_phone: null,
        support_link: null, amc_expiry: '2027-03-31', created_at: '', updated_at: '',
      },
    ]);
    h.createClaim.mockResolvedValue({
      id: 'c-1', vendor_id: 'v-1', asset_tag: null, asset_name: null, ticket_number: null,
      issue: 'Power port dead', outcome: null, replacement: false, created_at: '', vendor_name: 'Acme Systems',
    });
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Vendors/ }));
    expect(await screen.findByText('Acme Systems')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Acme Systems details' }));
    fireEvent.click(await screen.findByRole('button', { name: /add claim/i }));

    const issue = screen.getByLabelText(/issue/i) as HTMLTextAreaElement;
    const form = issue.closest('form') as HTMLFormElement;
    expect(form.noValidate).toBe(true);
    expect(issue.required).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /log claim/i }));
    expect(await screen.findByText('Issue is required')).toBeTruthy();
    expect(issue).toHaveAttribute('aria-invalid', 'true');
    expect(issue).toHaveAttribute('aria-describedby', 'opus-claim-issue-error');
    expect(document.activeElement).toBe(issue);
    expect(h.createClaim).not.toHaveBeenCalled();

    fireEvent.change(issue, { target: { value: 'Power port dead' } });
    expect(screen.queryByText('Issue is required')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /log claim/i }));
    await waitFor(() => expect(h.createClaim).toHaveBeenCalledWith(
      expect.objectContaining({ vendor_id: 'v-1', issue: 'Power port dead' }),
    ));
  });

  it('Coverage action opens the shared VendorCoverage breakdown for the vendor', async () => {
    h.listVendors.mockResolvedValue([
      {
        id: 'v-1', name: 'Acme Systems', contact_name: null, contact_email: null, contact_phone: null,
        support_link: null, amc_expiry: '2027-03-31', created_at: '', updated_at: '',
      },
    ]);
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Vendors/ }));
    expect(await screen.findByText('Acme Systems')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Coverage for Acme Systems' }));
    expect(await screen.findByRole('heading', { name: 'Asset Categories' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Departments' })).toBeTruthy();
    expect(screen.getByText('Unassigned (no assignee)')).toBeTruthy();
    expect(screen.getByText(/Derived from current assets/)).toBeTruthy();
    expect(h.getVendorCoverage).toHaveBeenCalledWith('v-1');
  });

  it('C11: tab pill glides via data-mo-key; selected tab transparent only in full mode', async () => {
    setMotionMode('full');
    renderMasters();
    await screen.findByText('Ada Lovelace');
    const tablist = screen.getByRole('tablist', { name: 'Master data' });
    expect(tablist.querySelectorAll('[data-mo-indicator]')).toHaveLength(1);
    const pill = tablist.querySelector('[data-mo-indicator]') as HTMLElement;
    // Hook measured on mount (jsdom offsets are 0 → measured 0px pill).
    expect(pill.style.width).toBe('0px');
    expect(screen.getByRole('tab', { name: /Vendors/ }).getAttribute('data-mo-key')).toBe('vendors');
    const usersTab = screen.getByRole('tab', { name: /Users/ }) as HTMLElement;
    expect(usersTab.style.backgroundColor).toBe('transparent');
    // User rows cascade in full mode.
    expect(document.querySelectorAll('tbody [data-mo-item]').length).toBeGreaterThan(0);
  });

  it('C11: vendor accordion — only one Collapsible panel open at a time', async () => {
    h.listVendors.mockResolvedValue([
      { id: 'v-1', name: 'Acme Systems', contact_name: null, contact_email: null, contact_phone: null, support_link: null, amc_expiry: null, created_at: '', updated_at: '' },
      { id: 'v-2', name: 'Beta Parts', contact_name: null, contact_email: null, contact_phone: null, support_link: null, amc_expiry: null, created_at: '', updated_at: '' },
    ]);
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Vendors/ }));
    expect(await screen.findByText('Acme Systems')).toBeTruthy();
    expect(document.querySelectorAll('[data-mo-collapsible][data-open="true"]')).toHaveLength(0);
    // Open vendor 1 claims…
    fireEvent.click(screen.getByRole('button', { name: 'Acme Systems details' }));
    expect(await screen.findByRole('button', { name: /add claim/i })).toBeTruthy();
    expect(document.querySelectorAll('[data-mo-collapsible][data-open="true"]')).toHaveLength(1);
    // …then vendor 2 coverage: vendor 1's panel must close (accordion).
    fireEvent.click(screen.getByRole('button', { name: 'Coverage for Beta Parts' }));
    await waitFor(() =>
      expect(document.querySelectorAll('[data-mo-collapsible][data-open="true"]')).toHaveLength(1),
    );
    const openEl = document.querySelector('[data-mo-collapsible][data-open="true"]') as HTMLElement;
    expect(openEl.id).toBe('opus-vendor-coverage-v-2');
    expect(document.getElementById('opus-vendor-claims-v-1')?.getAttribute('data-open')).toBe('false');
    expect(screen.getByRole('button', { name: 'Coverage for Beta Parts' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('C11: reduced motion — rows plain, selected tab keeps its own background', async () => {
    setMotionMode('reduced');
    renderMasters();
    await screen.findByText('Ada Lovelace');
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    const usersTab = screen.getByRole('tab', { name: /Users/ }) as HTMLElement;
    expect(usersTab.style.background).toBe('');
    expect(usersTab.getAttribute('aria-selected')).toBe('true');
  });

  it('a rejected disable toggle shows an inline alert above the table (not swallowed)', async () => {
    h.updateUser.mockRejectedValue(new Error('Cannot disable: last admin'));
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('button', { name: 'Disable Ada Lovelace' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Cannot disable: last admin');
    expect(h.updateUser.mock.calls[0][0]).toBe('u2');
    expect(h.updateUser.mock.calls[0][1]).toMatchObject({ active: false });
  });

  it('locations row keyboard guard: Enter on the inner Edit button edits (no detail), Enter on the row opens detail', async () => {
    h.listLocations.mockResolvedValue([
      { id: 'l1', site: 'Main Plant', building: 'Factory A', floor: 'Floor 2', room: 'Server Room', asset_count: 3, created_at: '' },
    ]);
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Locations/ }));
    const rowText = await screen.findByText(/Main Plant \/ Factory A/);
    const row = rowText.closest('tr') as HTMLElement;
    expect(row).toBeTruthy();

    // Enter originating on the inner Edit button runs the button (opens the
    // edit modal), not the row handler (which would open the detail modal).
    const editBtn = screen.getByRole('button', { name: /Edit Main Plant/ });
    fireEvent.keyDown(editBtn, { key: 'Enter' });
    expect(screen.queryByRole('dialog', { name: /Main Plant \/ Factory A/ })).toBeNull();
    fireEvent.click(editBtn);
    expect(await screen.findByRole('dialog', { name: 'Edit location' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit location' })).toBeNull());

    // Enter on the row itself (target = row) opens the detail modal.
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(await screen.findByRole('dialog', { name: /Main Plant \/ Factory A/ })).toBeTruthy();
  });
});


describe('OpusMasters tabs (audit #8)', () => {
  it('every tab carries a distinct outline icon — no repeated glyph', async () => {
    renderMasters();
    await screen.findByText('Ada Lovelace');
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(10);
    const iconOf = (tab: HTMLElement) => {
      const svg = tab.querySelector('svg');
      return svg?.getAttribute('class')?.match(/lucide-([a-z-]+)/)?.[1] ?? null;
    };
    const byLabel = new Map(tabs.map((t) => [t.textContent?.trim(), iconOf(t)]));
    expect(byLabel.get('Users')).toBe('users');
    expect(byLabel.get('Roles')).toBe('shield-check');
    expect(byLabel.get('Vendors')).toBe('truck');
    expect(byLabel.get('Locations')).toBe('map-pin');
    expect(byLabel.get('Departments')).toBe('building');
    expect(byLabel.get('Asset Categories')).toBe('layers');
    expect(byLabel.get('Ticket Types')).toBe('ticket');
    expect(byLabel.get('Priorities')).toBe('flag');
    expect(byLabel.get('Statuses')).toBe('circle-dot');
    expect(byLabel.get('Ticket Templates')).toBe('clipboard-list');
    // The audit defect: 9 of 10 tabs shared one Database glyph.
    expect(new Set(tabs.map(iconOf)).size).toBe(10);
    expect(tabs.some((t) => (t.querySelector('svg')?.getAttribute('class') ?? '').includes('lucide-database'))).toBe(false);
  });

  it('R20/D21: edge fades track the phone scroller position (right at rest, left at end, none when not overflowing)', async () => {
    renderMasters();
    await screen.findByText('Ada Lovelace');
    const tablist = screen.getByRole('tablist', { name: 'Master data' }) as HTMLElement;
    // jsdom has no layout: stub the strip geometry the fade math reads.
    let scrollLeft = 0;
    Object.defineProperties(tablist, {
      scrollWidth: { value: 1200, configurable: true },
      clientWidth: { value: 390, configurable: true },
      scrollLeft: { get: () => scrollLeft, set: (v: number) => { scrollLeft = v; }, configurable: true },
    });
    fireEvent.scroll(tablist);
    expect(tablist.className).toContain('op-mst-fade-right');
    expect(tablist.className).not.toContain('op-mst-fade-left');
    scrollLeft = 810; // 810 + 390 = 1200 = scrollWidth: scrolled to the end
    fireEvent.scroll(tablist);
    expect(tablist.className).toContain('op-mst-fade-left');
    expect(tablist.className).not.toContain('op-mst-fade-right');
    // A non-overflowing strip (desktop) fades neither edge.
    Object.defineProperty(tablist, 'scrollWidth', { value: 390, configurable: true });
    scrollLeft = 0;
    fireEvent.scroll(tablist);
    expect(tablist.className).not.toContain('op-mst-fade-left');
    expect(tablist.className).not.toContain('op-mst-fade-right');
  });
});

describe('OpusMasters shared MasterToolbar', () => {
  it('users: toolbar renders search + New User action', async () => {
    renderMasters();
    expect(await screen.findByRole('searchbox', { name: /search users/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /new user/i })).toBeTruthy();
  });

  it('vendors: toolbar search filters rows; filtered-empty copy + Clear resets', async () => {
    h.listVendors.mockResolvedValue([
      { id: 'v-1', name: 'Acme Systems', contact_name: 'Ada', contact_email: 'ada@acme.test', contact_phone: null, support_link: null, amc_expiry: null, created_at: '', updated_at: '' },
      { id: 'v-2', name: 'Beta Parts', contact_name: 'Ben', contact_email: 'ben@beta.test', contact_phone: null, support_link: null, amc_expiry: null, created_at: '', updated_at: '' },
    ]);
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Vendors/ }));
    expect(await screen.findByText('Acme Systems')).toBeTruthy();
    expect(screen.getByRole('button', { name: /add vendor/i })).toBeTruthy();
    const box = screen.getByRole('searchbox', { name: /search vendors/i });
    fireEvent.change(box, { target: { value: 'beta' } });
    await waitFor(() => expect(screen.queryByText('Acme Systems')).toBeNull());
    expect(screen.getByText('Beta Parts')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(await screen.findByText(/no vendors match your search\./i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /clear search/i }));
    expect(await screen.findByText('Acme Systems')).toBeTruthy();
  });

  it('templates: toolbar search + New template action; filtered-empty copy', async () => {
    h.listTemplates.mockResolvedValue([
      { id: 't-1', name: 'New-hire setup', ticket_type: 'INCIDENT', priority: 'MEDIUM', description: 'Laptop please', active: true, created_by: null, updated_by: null, created_at: '', updated_at: '', created_by_name: 'Admin' },
    ]);
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Ticket Templates/ }));
    expect(await screen.findByText('New-hire setup')).toBeTruthy();
    expect(screen.getByRole('button', { name: /new template/i })).toBeTruthy();
    const box = screen.getByRole('searchbox', { name: /search templates/i });
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(await screen.findByText(/no templates match your search\./i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /clear search/i }));
    expect(await screen.findByText('New-hire setup')).toBeTruthy();
  });

  it('lookups: toolbar search filters options; filtered-empty copy + Clear', async () => {
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Departments/ }));
    expect(await screen.findByLabelText('Label for ENG')).toBeTruthy();
    const box = screen.getByRole('searchbox', { name: /search options/i });
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(await screen.findByText(/no options match your search\./i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /clear search/i }));
    expect(await screen.findByLabelText('Label for ENG')).toBeTruthy();
  });
});

describe('OpusMasters F9b additions (#455)', () => {
  it('edit user with blank password omits password from the PATCH payload', async () => {
    h.updateUser.mockClear();
    renderMasters();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Ada Lovelace' }));
    await screen.findByRole('dialog', { name: 'Edit User' });
    fireEvent.change(screen.getByLabelText(/Full name/), { target: { value: 'Ada Updated' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(h.updateUser).toHaveBeenCalled());
    expect(h.updateUser.mock.calls[0][0]).toBe('u2');
    expect(h.updateUser.mock.calls[0][1]).toMatchObject({ name: 'Ada Updated' });
    expect(h.updateUser.mock.calls[0][1]).not.toHaveProperty('password');
  });

  it('roles tab renders the shared RolesManager (opus variant) and creates a role uppercased', async () => {
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Roles/ }));
    expect(await screen.findAllByText('Built-in')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /New role/ }));
    await screen.findByRole('dialog', { name: 'New role' });
    fireEvent.change(document.getElementById('role-code') as HTMLInputElement, { target: { value: 'helper' } });
    fireEvent.change(document.getElementById('role-name') as HTMLInputElement, { target: { value: 'Helper' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create role' }));
    await waitFor(() => expect(h.createRole).toHaveBeenCalled());
    expect(h.createRole.mock.calls.at(-1)?.[0]).toMatchObject({ code: 'HELPER', name: 'Helper' });
  });

  it('lookup create canonical-code 400 surfaces as role=alert (ticket_* allowlist)', async () => {
    h.createMasterOption.mockRejectedValueOnce(new Error('code must be one of: LOW, MEDIUM for this family'));
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Departments/ }));
    await screen.findByLabelText('Label for ENG');
    fireEvent.change(screen.getByLabelText('New label'), { target: { value: 'Blocker' } });
    fireEvent.change(screen.getByLabelText(/^Code/), { target: { value: 'blocker' } });
    fireEvent.click(screen.getByRole('button', { name: /Add option/ }));
    expect(await screen.findByText(/code must be one of: LOW, MEDIUM/)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('code must be one of');
  });

  it('vendor create normalizes blank contact fields to null (normalizeVendor)', async () => {
    h.createVendor.mockClear();
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Vendors/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Add vendor/ }));
    await screen.findByRole('dialog', { name: 'Add vendor' });
    fireEvent.change(screen.getByLabelText(/Name \*/), { target: { value: 'Beta Parts' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(h.createVendor).toHaveBeenCalled());
    expect(h.createVendor.mock.calls.at(-1)?.[0]).toEqual({
      name: 'Beta Parts', contact_name: null, contact_email: null, contact_phone: null, support_link: null, amc_expiry: null,
    });
  });

  it('template empty submit shows Name FieldError instead of a disabled submit (#293)', async () => {
    h.createTemplate.mockClear();
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Ticket Templates/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Create template' }));
    expect(await screen.findByText('Name is required')).toBeTruthy();
    expect(h.createTemplate).not.toHaveBeenCalled();
  });

  it('location detail drawer shows asset count + empty copy; Edit closes detail (one dialog at a time)', async () => {
    h.listLocations.mockResolvedValue([
      { id: 'l1', site: 'Main Plant', building: 'Factory A', floor: 'Floor 2', room: 'Server Room', asset_count: 3, created_at: '' },
    ]);
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Locations/ }));
    const rowText = await screen.findByText(/Main Plant \/ Factory A/);
    fireEvent.click(rowText);
    expect(await screen.findByRole('dialog', { name: /Main Plant \/ Factory A/ })).toBeTruthy();
    expect(await screen.findByText('3 assets at this location')).toBeTruthy();
    expect(await screen.findByText('No assets at this location.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Edit Main Plant/ }));
    expect(await screen.findByRole('dialog', { name: 'Edit location' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: /Main Plant \/ Factory A/ })).toBeNull();
  });
});

describe('OpusMasters (non-admin gate)', () => {
  beforeEach(() => setRole('AGENT'));
  it('shows the Admins only gate and never queries users or masters', async () => {
    h.listUsers.mockClear();
    h.getMasters.mockClear();
    renderMasters();
    expect(await screen.findByText('Admins only')).toBeTruthy();
    expect(screen.getByText('Only administrators can manage users and master data.')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /Users/ })).toBeNull();
    expect(h.listUsers).not.toHaveBeenCalled();
    expect(h.getMasters).not.toHaveBeenCalled();
  });
});
