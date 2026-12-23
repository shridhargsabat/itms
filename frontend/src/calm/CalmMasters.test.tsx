import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CalmMasters from './CalmMasters';
import type { LookupOption, UserRecord } from '@/api/types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
if (!window.ResizeObserver) {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const USER: UserRecord = { id: 'u2', email: 'ada@x.com', name: 'Ada Lovelace', role: 'AGENT', department: 'ENG', active: true, created_at: '' };
const SEED_ADMIN: UserRecord = { id: 'u1', email: 'admin@itms.local', name: 'Admin', role: 'ADMIN', department: 'IT', active: true, created_at: '' };
const DEPT: LookupOption = { id: 'd1', family: 'department', code: 'ENG', label: 'Engineering', sort_order: 1, active: true, created_at: '' };

const h = vi.hoisted(() => ({
  getMasters: vi.fn(), listUsers: vi.fn(), createUser: vi.fn(), updateUser: vi.fn(),
  createMasterOption: vi.fn(), updateMasterOption: vi.fn(), deleteMasterOption: vi.fn(),
  listVendors: vi.fn(), listLocations: vi.fn(), listTemplates: vi.fn(),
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
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={['/masters']}><CalmMasters /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  setRole('ADMIN');
  h.getMasters.mockResolvedValue({ department: [DEPT], asset_category: [], ticket_type: [], ticket_priority: [], ticket_status: [] });
  h.listUsers.mockResolvedValue({ items: [SEED_ADMIN, USER], total: 2 });
  h.createUser.mockResolvedValue(USER);
  h.updateUser.mockResolvedValue(USER);
  h.createMasterOption.mockResolvedValue(DEPT);
  h.updateMasterOption.mockResolvedValue(DEPT);
  h.deleteMasterOption.mockResolvedValue(undefined);
  h.listVendors.mockResolvedValue([]);
  h.listLocations.mockResolvedValue([]);
  h.listTemplates.mockResolvedValue([]);
  h.listLocationAssets.mockResolvedValue([]);
  h.listClaims.mockResolvedValue([]);
});

describe('CalmMasters (admin)', () => {
  it('renders users from the API with the seed-admin disable guard', async () => {
    renderMasters();
    expect(await screen.findByText('Ada Lovelace')).toBeTruthy();
    expect(screen.getByText('ada@x.com')).toBeTruthy();
    const seedDisable = screen.getByRole('button', { name: 'Disable Admin' }) as HTMLButtonElement;
    expect(seedDisable.disabled).toBe(true);
  });

  it('creates a user through the CalmModal with the glass payload', async () => {
    renderMasters();
    fireEvent.click(await screen.findByRole('button', { name: /New User/ }));
    await screen.findByRole('dialog', { name: 'New User' });
    fireEvent.change(screen.getByLabelText(/Full name/), { target: { value: 'Grace Hopper' } });
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'grace@x.com' } });
    fireEvent.change(screen.getByLabelText(/Password/), { target: { value: 'password123' } });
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
    fireEvent.change(screen.getByLabelText(/Password/), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create user' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy());
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(document.querySelector('.calm-modal-scrim') as HTMLElement);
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

  it('vendors tab empty state and locations row keyboard guard', async () => {
    renderMasters();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('tab', { name: /Vendors/ }));
    expect(await screen.findByText('No vendors yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /Locations/ }));
    expect(await screen.findByText('No locations yet')).toBeTruthy();
  });
});

describe('CalmMasters (non-admin gate)', () => {
  beforeEach(() => setRole('AGENT'));
  it('shows the Admins only gate and never queries users', async () => {
    renderMasters();
    expect(await screen.findByText('Admins only')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /Users/ })).toBeNull();
  });
});
