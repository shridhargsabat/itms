import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Masters from './Masters';
import { setMotionMode } from '@/motion/testing';
import * as api from '@/api/client';
import type { TicketTemplate } from '@/api/types';

// RTL auto-cleanup is off in this repo — clean up explicitly.
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  setMotionMode('off');
});

// jsdom lacks ResizeObserver; ScrollX mounts one.
if (!window.ResizeObserver) {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
// jsdom lacks scrollIntoView; the shared Select calls it on open.
window.HTMLElement.prototype.scrollIntoView = vi.fn();

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getMasters: vi.fn(),
    getRoles: vi.fn(),
    listUsers: vi.fn(),
    listLocations: vi.fn(),
    createLocation: vi.fn(),
    listVendors: vi.fn(),
    getVendorCoverage: vi.fn(),
    listTemplates: vi.fn(),
    listClaims: vi.fn(),
    createClaim: vi.fn(),
    updateMasterOption: vi.fn(),
    createTemplate: vi.fn(),
  };
});

beforeEach(() => {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u-admin', email: 'admin@itms.local', name: 'IT Admin', role: 'ADMIN', department: 'IT' }),
  );
  vi.mocked(api.getMasters).mockResolvedValue({
    department: [],
    asset_category: [],
    ticket_type: [],
    ticket_priority: [],
    ticket_status: [],
  });
  vi.mocked(api.getRoles).mockResolvedValue([
    { code: 'ADMIN', name: 'Administrator', description: '', tier: 'admin', is_system: true, active: true, user_count: 1 },
    { code: 'OPS_LEAD', name: 'Ops Lead', description: '', tier: 'staff', is_system: false, active: true, user_count: 0 },
    { code: 'EMPLOYEE', name: 'Employee', description: '', tier: 'requester', is_system: true, active: true, user_count: 5 },
    { code: 'RETIRED_ROLE', name: 'Retired Role', description: '', tier: 'requester', is_system: false, active: false, user_count: 0 },
  ]);
  vi.mocked(api.listUsers).mockResolvedValue({ items: [], total: 0 });
  vi.mocked(api.listLocations).mockResolvedValue([]);
  vi.mocked(api.listVendors).mockResolvedValue([]);
  vi.mocked(api.getVendorCoverage).mockResolvedValue({
    vendor_id: 'v-1',
    vendor_name: 'Acme Systems',
    amc_expiry: '2027-03-31',
    total_assets: 5,
    by_category: [{ category: 'LAPTOP', label: 'Laptop', count: 5 }],
    by_location: [],
    unassigned_location: 0,
    by_department: [{ department: 'Engineering', count: 4 }],
    unassigned_department: 1,
    claims_total: 1,
    claims_replacement: 0,
    active_tickets: 0,
  });
  vi.mocked(api.listTemplates).mockResolvedValue([]);
  vi.mocked(api.listClaims).mockResolvedValue([]);
  vi.mocked(api.createClaim).mockResolvedValue({
    id: 'c-1', vendor_id: 'v-1', asset_id: null, ticket_id: null, asset_tag: null, asset_name: null, ticket_number: null,
    issue: 'Power port dead', outcome: null, replacement: false, created_at: '', vendor_name: 'Acme Systems',
  });
});

function renderMasters() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <Masters />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Masters tabs (task 17)', () => {
  it('masters defaults to the first tab and never clips tab labels', async () => {
    renderMasters();
    expect(await screen.findByRole('tab', { selected: true })).toHaveTextContent('Users');
    expect(screen.queryByText(/statuse\.\.\./i)).not.toBeInTheDocument();
  });
});

describe('Masters M9 search landmarks', () => {
  it('wraps the users search box in a search landmark; submit keeps the filter', async () => {
    renderMasters();
    const box = (await screen.findByRole('searchbox', { name: /search users/i })) as HTMLInputElement;
    const landmark = screen.getByRole('search');
    expect(landmark.tagName).toBe('FORM');
    expect(landmark).toContainElement(box);
    fireEvent.change(box, { target: { value: 'priya' } });
    fireEvent.submit(landmark);
    expect(box.value).toBe('priya');
  });

  it('wraps the locations search box in a search landmark; submit keeps the filter', async () => {
    renderMasters();
    fireEvent.click(screen.getByRole('tab', { name: /locations/i }));
    const box = (await screen.findByRole('searchbox', { name: /search locations/i })) as HTMLInputElement;
    const landmark = screen.getByRole('search');
    expect(landmark.tagName).toBe('FORM');
    expect(landmark).toContainElement(box);
    fireEvent.change(box, { target: { value: 'hq' } });
    fireEvent.submit(landmark);
    expect(box.value).toBe('hq');
  });
});

describe('Masters tab load failures (#276)', () => {
  it('Users tab failure renders an error panel with Retry, and Retry recovers', async () => {
    vi.mocked(api.listUsers).mockRejectedValueOnce(new Error('users unavailable'));
    renderMasters();
    expect(await screen.findByText(/couldn't load users/i)).toBeInTheDocument();
    expect(screen.getByText(/users unavailable/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => {
      expect(screen.queryByText(/couldn't load users/i)).not.toBeInTheDocument();
    });
  });

  it('lookup tab failure renders an error panel with Retry, and Retry recovers', async () => {
    vi.mocked(api.getMasters).mockRejectedValueOnce(new Error('masters unavailable'));
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /departments/i }));
    expect(await screen.findByText(/couldn't load options/i)).toBeInTheDocument();
    expect(screen.getByText(/masters unavailable/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => {
      expect(screen.queryByText(/couldn't load options/i)).not.toBeInTheDocument();
    });
  });

  it('Vendors tab failure renders an error panel with Retry, and Retry recovers', async () => {
    vi.mocked(api.listVendors).mockRejectedValueOnce(new Error('vendors unavailable'));
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /vendors/i }));
    expect(await screen.findByText(/couldn't load vendors/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => {
      expect(screen.queryByText(/couldn't load vendors/i)).not.toBeInTheDocument();
    });
  });

  it('Locations tab failure renders an error panel with Retry, and Retry recovers', async () => {
    vi.mocked(api.listLocations).mockRejectedValueOnce(new Error('locations unavailable'));
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /locations/i }));
    expect(await screen.findByText(/couldn't load locations/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => {
      expect(screen.queryByText(/couldn't load locations/i)).not.toBeInTheDocument();
    });
  });

  it('Templates tab failure renders an error panel with Retry, and Retry recovers', async () => {
    vi.mocked(api.listTemplates).mockRejectedValueOnce(new Error('templates unavailable'));
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /ticket templates/i }));
    expect(await screen.findByText(/couldn't load templates/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => {
      expect(screen.queryByText(/couldn't load templates/i)).not.toBeInTheDocument();
    });
  });

  // #275: a location save failure must render inside its own open modal
  // (role="alert" within the dialog), not behind the modal's scrim.
  it('location save error renders inside the open modal as an alert', async () => {
    vi.mocked(api.createLocation).mockRejectedValue(new Error('duplicate location'));
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /locations/i }));
    fireEvent.click(await screen.findByRole('button', { name: /add location/i }));
    const dialog = await screen.findByRole('dialog');
    const siteInput = within(dialog).getByLabelText(/site/i);
    fireEvent.change(siteInput, { target: { value: 'Main Plant' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /^create$/i }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('duplicate location');
    // Modal stays open on failure so the user can correct and resubmit.
    expect(within(dialog).getByRole('button', { name: /^create$/i })).toBeInTheDocument();
  });

  it('empty template submit shows a Name FieldError instead of a silent disabled button (R3-FE-37)', async () => {
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /ticket templates/i }));
    const createBtn = await screen.findByRole('button', { name: /create template/i });
    expect(createBtn).not.toBeDisabled();
    fireEvent.click(createBtn);
    expect(await screen.findByText('Name is required')).toBeInTheDocument();
    expect(document.getElementById('template-name')).toHaveAttribute('aria-invalid', 'true');
    expect(document.getElementById('template-name')).toHaveAttribute('aria-describedby', 'template-name-error');
  });
});

describe('Masters Roles tab + role dropdowns from /api/v1/roles', () => {
  it('renders the shared RolesManager on the Roles tab', async () => {
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /roles/i }));
    expect(await screen.findByText('OPS_LEAD')).toBeInTheDocument();
    expect(screen.getByText('Ops Lead')).toBeInTheDocument();
  });

  it('create-user role dropdown offers active roles from the API only (inactive excluded)', async () => {
    renderMasters();
    fireEvent.click(await screen.findByRole('button', { name: /new user/i }));
    const trigger = await screen.findByRole('button', { name: 'Role' });
    fireEvent.click(trigger);
    expect(await screen.findByRole('option', { name: 'Ops Lead' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Employee' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Retired Role' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'Ops Lead' }));
    expect(trigger).toHaveTextContent('Ops Lead');
  });

  it('role filter includes inactive roles from the API', async () => {
    renderMasters();
    // Filter trigger shows the current value ('All Roles'); open it.
    const filter = (await screen.findAllByRole('button')).find((b) => b.textContent?.trim() === 'All Roles');
    expect(filter).toBeDefined();
    fireEvent.click(filter!);
    expect(await screen.findByRole('option', { name: 'Retired Role' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Ops Lead' })).toBeInTheDocument();
  });
});

// R3-FE-21 (#272): saving one lookup row clears only that row's draft —
// other rows' in-progress edits survive. R3-FE-22 (#273): template-create
// typing done during the in-flight save survives the success clear.
describe('Masters lookup draft scope + template typing preserved (#272 #273)', () => {
  it('lookup save clears only the saved row draft, keeping other rows edits', async () => {
    vi.mocked(api.getMasters).mockResolvedValue({
      department: [
        { id: 'o1', family: 'department', code: 'ENG', label: 'Engineering', sort_order: 1, active: true, created_at: '' },
        { id: 'o2', family: 'department', code: 'HR', label: 'Human Resources', sort_order: 2, active: true, created_at: '' },
      ],
      asset_category: [],
      ticket_type: [],
      ticket_priority: [],
      ticket_status: [],
    });
    vi.mocked(api.updateMasterOption).mockResolvedValue({} as never);
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /departments/i }));
    const engInput = await screen.findByDisplayValue('Engineering');
    const hrInput = await screen.findByDisplayValue('Human Resources');
    fireEvent.change(engInput, { target: { value: 'Engineering!' } });
    fireEvent.change(hrInput, { target: { value: 'Human Resources!' } });
    fireEvent.click(screen.getAllByRole('button', { name: /^save$/i })[0]);
    await waitFor(() => expect(api.updateMasterOption).toHaveBeenCalledWith('o1', { label: 'Engineering!', sort_order: 1 }));
    // Row 2's unsaved edit must still be there after row 1's save succeeds.
    await waitFor(() => expect(screen.getByDisplayValue('Human Resources!')).toBeInTheDocument());
  });

  it('template create preserves name/description typed during the save', async () => {
    let resolveCreate!: (v: TicketTemplate) => void;
    vi.mocked(api.createTemplate).mockReturnValue(new Promise<TicketTemplate>((r) => { resolveCreate = r; }));
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /ticket templates/i }));
    const nameInput = (await screen.findByPlaceholderText(/new-hire setup/i)) as HTMLInputElement;
    const descInput = (await screen.findByPlaceholderText(/steps\/details/i)) as HTMLTextAreaElement;
    fireEvent.change(nameInput, { target: { value: 'New hire' } });
    fireEvent.change(descInput, { target: { value: 'Steps' } });
    fireEvent.click(screen.getByRole('button', { name: /create template/i }));
    await waitFor(() => expect(api.createTemplate).toHaveBeenCalledTimes(1));
    // Keep typing the NEXT template while the first create is in flight.
    fireEvent.change(nameInput, { target: { value: 'New hire v2' } });
    fireEvent.change(descInput, { target: { value: 'Steps v2' } });
    resolveCreate({} as TicketTemplate);
    await waitFor(() => expect(nameInput.value).toBe('New hire v2'));
    await waitFor(() => expect(descInput.value).toBe('Steps v2'));
  });
});

describe('Masters vendor coverage (glass)', () => {
  it('Coverage action opens the shared VendorCoverage breakdown for the vendor', async () => {
    vi.mocked(api.listVendors).mockResolvedValue([
      {
        id: 'v-1', name: 'Acme Systems', contact_name: null, contact_email: null, contact_phone: null,
        support_link: null, amc_expiry: '2027-03-31', created_at: '', updated_at: '',
      },
    ]);
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /vendors/i }));
    expect(await screen.findByText('Acme Systems')).toBeInTheDocument();

    const coverageBtn = screen.getByRole('button', { name: 'Coverage for Acme Systems' });
    expect(coverageBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(coverageBtn);

    expect(await screen.findByRole('heading', { name: 'Asset Categories' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Departments' })).toBeInTheDocument();
    expect(screen.getByText('Engineering')).toBeInTheDocument();
    expect(screen.getByText('Unassigned (no assignee)')).toBeInTheDocument();
    expect(screen.getByText(/Derived from current assets/)).toBeInTheDocument();
    expect(api.getVendorCoverage).toHaveBeenCalledWith('v-1');
    expect(coverageBtn).toHaveAttribute('aria-expanded', 'true');
  });
});

// #274 (R3-FE-23): the claim form validates at submit with a FieldError —
// no native `required` bubble, no silent disabled submit.
describe('Masters claim form validation (glass, #274)', () => {
  it('empty submit shows a focused FieldError and never calls createClaim', async () => {
    vi.mocked(api.listVendors).mockResolvedValue([
      {
        id: 'v-1', name: 'Acme Systems', contact_name: null, contact_email: null, contact_phone: null,
        support_link: null, amc_expiry: '2027-03-31', created_at: '', updated_at: '',
      },
    ]);
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /vendors/i }));
    expect(await screen.findByText('Acme Systems')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Acme Systems'));
    fireEvent.click(await screen.findByRole('button', { name: /add claim/i }));

    const issue = screen.getByLabelText(/issue/i) as HTMLTextAreaElement;
    const form = issue.closest('form') as HTMLFormElement;
    expect(form.noValidate).toBe(true);
    expect(issue.required).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /log claim/i }));
    expect(await screen.findByText('Issue is required')).toBeInTheDocument();
    expect(issue).toHaveAttribute('aria-invalid', 'true');
    expect(issue).toHaveAttribute('aria-describedby', 'claim-issue-error');
    expect(document.activeElement).toBe(issue);
    expect(api.createClaim).not.toHaveBeenCalled();

    // Typing clears the error; a valid submit goes through (trimmed).
    fireEvent.change(issue, { target: { value: '  Power port dead  ' } });
    expect(screen.queryByText('Issue is required')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /log claim/i }));
    await waitFor(() => expect(api.createClaim).toHaveBeenCalledWith(
      expect.objectContaining({ vendor_id: 'v-1', issue: 'Power port dead' }),
    ));
  });
});

describe('Masters shared MasterToolbar standardization', () => {
  const V1 = { id: 'v-1', name: 'Acme Systems', contact_name: 'Ada', contact_email: 'ada@acme.test', contact_phone: null, support_link: null, amc_expiry: null, created_at: '', updated_at: '' } as never;
  const V2 = { id: 'v-2', name: 'Beta Parts', contact_name: 'Ben', contact_email: 'ben@beta.test', contact_phone: null, support_link: null, amc_expiry: null, created_at: '', updated_at: '' } as never;

  it('vendors: toolbar search filters rows; filtered-empty copy differs and Clear resets', async () => {
    vi.mocked(api.listVendors).mockResolvedValue([V1, V2]);
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /vendors/i }));
    expect(await screen.findByText('Acme Systems')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /add vendor/i })).toBeInTheDocument();
    const box = screen.getByRole('searchbox', { name: /search vendors/i });
    fireEvent.change(box, { target: { value: 'beta' } });
    await waitFor(() => expect(screen.queryByText('Acme Systems')).not.toBeInTheDocument());
    expect(screen.getByText('Beta Parts')).toBeInTheDocument();
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(await screen.findByText(/no vendors match your search\./i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /clear search/i }));
    expect(await screen.findByText('Acme Systems')).toBeInTheDocument();
  });

  it('templates: toolbar search filters by name/type; New template action present; filtered-empty copy', async () => {
    vi.mocked(api.listTemplates).mockResolvedValue([
      { id: 't-1', name: 'New-hire setup', ticket_type: 'INCIDENT', priority: 'MEDIUM', description: 'Laptop please', active: true, created_by: null, updated_by: null, created_at: '', updated_at: '', created_by_name: 'Admin' },
    ] as TicketTemplate[]);
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /ticket templates/i }));
    expect(await screen.findByText('New-hire setup')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /new template/i })).toBeInTheDocument();
    const box = screen.getByRole('searchbox', { name: /search templates/i });
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(await screen.findByText(/no templates match your search\./i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /clear search/i }));
    expect(await screen.findByText('New-hire setup')).toBeInTheDocument();
  });

  it('lookups: toolbar search filters options by label/code; filtered-empty copy + Clear', async () => {
    vi.mocked(api.getMasters).mockResolvedValue({
      department: [
        { id: 'd1', family: 'department', code: 'FIN', label: 'Finance', sort_order: 1, active: true, created_at: '' },
        { id: 'd2', family: 'department', code: 'ENG', label: 'Engineering', sort_order: 2, active: true, created_at: '' },
      ],
      asset_category: [], ticket_type: [], ticket_priority: [], ticket_status: [],
    } as never);
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /departments/i }));
    const box = await screen.findByRole('searchbox', { name: /search options/i });
    const finInput = await screen.findByDisplayValue('Finance');
    expect(finInput).toBeTruthy();
    fireEvent.change(box, { target: { value: 'eng' } });
    await waitFor(() => expect(screen.queryByDisplayValue('Finance')).not.toBeInTheDocument());
    expect(screen.getByDisplayValue('Engineering')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(await screen.findByText(/no options match your search\./i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /clear search/i }));
    expect(await screen.findByDisplayValue('Finance')).toBeTruthy();
  });

  it('locations: a search with no hits shows the filtered-empty copy, not "No locations yet"', async () => {
    vi.mocked(api.listLocations).mockResolvedValue([]);
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /locations/i }));
    const box = await screen.findByRole('searchbox', { name: /search locations/i });
    fireEvent.change(box, { target: { value: 'nowhere' } });
    expect(await screen.findByText(/no locations match your search\./i)).toBeInTheDocument();
    expect(screen.queryByText(/no locations yet/i)).not.toBeInTheDocument();
  });

  it('roles: shared bar search filters roles and New role sits in the bar', async () => {
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /roles/i }));
    expect(await screen.findByText('OPS_LEAD')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /new role/i })).toBeInTheDocument();
    const box = screen.getByRole('searchbox', { name: /search roles/i });
    fireEvent.change(box, { target: { value: 'ops' } });
    await waitFor(() => expect(screen.queryByText('ADMIN')).not.toBeInTheDocument());
    expect(screen.getByText('OPS_LEAD')).toBeInTheDocument();
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(await screen.findByText(/no roles match your search\./i)).toBeInTheDocument();
  });

  it('users: toolbar renders search + role/department filters + New User', async () => {
    renderMasters();
    expect(await screen.findByRole('searchbox', { name: /search users/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /new user/i })).toBeInTheDocument();
  });
});

describe('Masters glass motion (C14)', () => {
  it('reduced mode: option rows render plain — no stagger item, no legacy list entrance', async () => {
    setMotionMode('reduced');
    vi.mocked(api.getMasters).mockResolvedValue({
      department: [
        { id: 'o1', family: 'department', code: 'ENG', label: 'Engineering', sort_order: 1, active: true, created_at: '' },
      ],
      asset_category: [], ticket_type: [], ticket_priority: [], ticket_status: [],
    } as never);
    const { container } = renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /departments/i }));
    expect(await screen.findByDisplayValue('Engineering')).toBeInTheDocument();
    expect(container.querySelector('.animate-list-in')).toBeNull();
    expect(container.querySelector('tr[data-mo-item]')).toBeNull();
  });
});
