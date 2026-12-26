import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConsoleLicenses from './ConsoleLicenses';
import type { License } from '@/api/types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

if (!window.ResizeObserver) {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.matchMedia = ((query: string): MediaQueryList => ({
  matches: query.includes('prefers-reduced-motion'), media: query, onchange: null,
  addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const LIC: License = {
  id: 'lic1', name: 'Microsoft 365', vendor: 'Microsoft', license_type: 'SUBSCRIPTION',
  seats_total: 10, seats_used: 4, cost_per_seat: 1200, cost_total: 12000, currency: 'INR',
  expiry_date: '2999-01-01', renewal_cost: 13000, notes: 'Finance-owned', active: true,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
};

const h = vi.hoisted(() => ({
  getLicenses: vi.fn(), getLicenseAlerts: vi.fn(), getLicenseDetail: vi.fn(),
  createLicense: vi.fn(), updateLicense: vi.fn(), deleteLicense: vi.fn(),
  assignSeat: vi.fn(), revokeSeat: vi.fn(), listUsers: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

function renderLicenses(path = '/licenses') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}><ConsoleLicenses /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'a@x.com', name: 'A', role: 'ADMIN', department: 'IT' }));
  h.getLicenses.mockResolvedValue({ items: [LIC], total: 1 });
  h.getLicenseAlerts.mockResolvedValue({ expired: [], expiring_30: [], expiring_60: [], expiring_90: [] });
  h.getLicenseDetail.mockResolvedValue({
    license: LIC,
    allocations: [{ id: 'al1', license_id: 'lic1', user_id: 'u9', assigned_at: '2026-02-01T00:00:00Z', revoked_at: null, user_name: 'Ada', user_email: 'ada@x.com' }],
  });
  h.listUsers.mockResolvedValue({
    items: [
      { id: 'u9', name: 'Ada', email: 'ada@x.com' },
      { id: 'u2', name: 'Bea', email: 'bea@x.com' },
    ],
    total: 2,
  });
  h.createLicense.mockResolvedValue(LIC);
  h.updateLicense.mockResolvedValue(LIC);
  h.deleteLicense.mockResolvedValue(undefined);
  h.assignSeat.mockResolvedValue({});
  h.revokeSeat.mockResolvedValue({});
});

describe('ConsoleLicenses', () => {
  it('renders the register with summary strip, seats bar and status columns', async () => {
    const { container } = renderLicenses();
    expect(await screen.findByText('Microsoft 365')).toBeTruthy();
    expect(screen.getByText('4/10 · 40%')).toBeTruthy();
    expect(screen.getByText('₹1,200')).toBeTruthy();
    expect(screen.queryByText('INR 1,200')).toBeNull();
    expect(screen.getByText('₹7,200')).toBeTruthy();
    expect(screen.getByText('Utilization')).toBeTruthy();
    expect(screen.getByText('Wasted spend / yr')).toBeTruthy();
    container.querySelectorAll('thead th').forEach((th) => expect(th.getAttribute('scope')).toBe('col'));
  });

  it('groups wasted spend by currency — never sums USD seats as INR', async () => {
    const licUsd: License = { ...LIC, id: 'lic2', name: 'Figma', currency: 'USD', cost_per_seat: 100, cost_total: 1000, renewal_cost: null };
    h.getLicenses.mockResolvedValue({ items: [LIC, licUsd], total: 2 });
    renderLicenses();
    expect(await screen.findByText('Microsoft 365')).toBeTruthy();
    // INR: 6 unused × ₹1,200 = ₹7,200 · USD: 6 unused × $100 = $600.
    expect(await screen.findByText('₹7,200 · $600')).toBeTruthy();
  });

  it('non-admin sees a read-only register (no register/edit/delete)', async () => {
    localStorage.setItem('itms_user', JSON.stringify({ id: 'u3', email: 'e@x.com', name: 'E', role: 'EMPLOYEE', department: 'IT' }));
    renderLicenses();
    expect(await screen.findByText('Microsoft 365')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Register License/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete Microsoft 365/ })).toBeNull();
  });

  it('shows the empty state when the register is empty', async () => {
    h.getLicenses.mockResolvedValue({ items: [], total: 0 });
    renderLicenses();
    expect(await screen.findByText('No licenses registered yet')).toBeTruthy();
  });

  it('shows error + Retry when the list fails', async () => {
    h.getLicenses.mockRejectedValue(new Error('boom-licenses'));
    renderLicenses();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('boom-licenses');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('keyboard Enter on a row opens the drawer; Escape restores focus to the row', async () => {
    renderLicenses();
    const row = (await screen.findByText('Microsoft 365')).closest('tr') as HTMLElement;
    expect(row.tabIndex).toBe(0);
    row.focus();
    fireEvent.keyDown(row, { key: 'Enter' });
    const dialog = await screen.findByRole('dialog', { name: /License Microsoft 365/ });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(await screen.findByText('Ada')).toBeTruthy();
    expect(screen.getByText('ada@x.com')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /License Microsoft 365/ })).toBeNull());
    expect(document.activeElement).toBe(row);
  });

  it('Enter on the inner Edit button opens the edit dialog, not the drawer (row keydown guard)', async () => {
    renderLicenses();
    const editBtn = await screen.findByRole('button', { name: 'Edit Microsoft 365' });
    editBtn.focus();
    // Browsers synthesize a click from an unprevented Enter keydown on a
    // button; jsdom does not. fireEvent returns false when the event was
    // default-prevented, so dispatch the click only when a browser would.
    // (On the pre-fix code the row handler prevented default and opened the
    // drawer, so this click never fires and both asserts below fail.)
    const notPrevented = fireEvent.keyDown(editBtn, { key: 'Enter' });
    if (notPrevented) fireEvent.click(editBtn);
    expect(await screen.findByRole('dialog', { name: 'Edit License' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: /License Microsoft 365/ })).toBeNull();
    // Enter on the row itself still opens the drawer.
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit License' })).toBeNull());
    const row = screen.getByText('Microsoft 365').closest('tr') as HTMLElement;
    row.focus();
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(await screen.findByRole('dialog', { name: /License Microsoft 365/ })).toBeTruthy();
  });

  it('assigns a seat through the drawer and calls the API with license + user ids', async () => {
    renderLicenses();
    fireEvent.click(await screen.findByText('Microsoft 365'));
    await screen.findByRole('dialog', { name: /License Microsoft 365/ });
    fireEvent.click(await screen.findByRole('button', { name: /Assign seat/ }));
    fireEvent.click(screen.getByLabelText('User to assign'));
    fireEvent.click(await screen.findByRole('option', { name: /Bea/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
    await waitFor(() => expect(h.assignSeat).toHaveBeenCalled());
    expect(h.assignSeat.mock.calls[0][0]).toBe('lic1');
    expect(h.assignSeat.mock.calls[0][1]).toBe('u2');
  });

  it('surfaces an inactive-license 422 from assign as an alert message', async () => {
    h.assignSeat.mockRejectedValue(new Error('License is inactive'));
    renderLicenses();
    fireEvent.click(await screen.findByText('Microsoft 365'));
    await screen.findByRole('dialog', { name: /License Microsoft 365/ });
    fireEvent.click(await screen.findByRole('button', { name: /Assign seat/ }));
    fireEvent.click(screen.getByLabelText('User to assign'));
    fireEvent.click(await screen.findByRole('option', { name: /Bea/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('License is inactive');
    expect(screen.getByRole('dialog', { name: /License Microsoft 365/ })).toBeTruthy();
  });

  // #258: the picker offers ACTIVE, unallocated users only (backend
  // requires an active user) — inactive accounts never appear as options.
  it('seat picker offers only active, unallocated users (#258)', async () => {
    h.listUsers.mockResolvedValue({
      items: [
        { id: 'u2', name: 'Bea', email: 'bea@x.com', active: true },
        { id: 'u3', name: 'Gone Gary', email: 'gary@x.com', active: false },
        { id: 'u9', name: 'Ada', email: 'ada@x.com', active: true },
      ],
      total: 3,
    });
    renderLicenses();
    fireEvent.click(await screen.findByText('Microsoft 365'));
    await screen.findByRole('dialog', { name: /License Microsoft 365/ });
    fireEvent.click(await screen.findByRole('button', { name: /Assign seat/ }));
    fireEvent.click(screen.getByLabelText('User to assign'));
    expect(await screen.findByRole('option', { name: /Bea/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Gone Gary/ })).toBeNull();
    expect(screen.queryByRole('option', { name: /Ada/ })).toBeNull();
  });

  it('blocks drawer dismissal while an assign is pending', async () => {
    h.assignSeat.mockReturnValue(new Promise(() => {}));
    renderLicenses();
    fireEvent.click(await screen.findByText('Microsoft 365'));
    const dialog = await screen.findByRole('dialog', { name: /License Microsoft 365/ });
    fireEvent.click(await screen.findByRole('button', { name: /Assign seat/ }));
    fireEvent.click(screen.getByLabelText('User to assign'));
    fireEvent.click(await screen.findByRole('option', { name: /Bea/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Assigning…' })).toBeTruthy());
    expect((screen.getByRole('button', { name: 'Close license details' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(document.querySelector('.con-drawer-scrim') as HTMLElement);
    expect(screen.getByRole('dialog', { name: /License Microsoft 365/ })).toBe(dialog);
  });

  it('validates the register form inline, then creates with the money fields', async () => {
    renderLicenses();
    fireEvent.click(await screen.findByRole('button', { name: /Register License/ }));
    await screen.findByRole('dialog', { name: 'Register License' });
    fireEvent.click(screen.getByRole('button', { name: 'Register' }));
    expect(await screen.findByText('Software name is required')).toBeTruthy();
    expect(document.activeElement?.id).toBe('con-license-name');
    const nameInput = document.getElementById('con-license-name') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'Figma' } });
    // Server 422 surfaces inline.
    h.createLicense.mockRejectedValue(new Error('cost_per_seat must be >= 0'));
    fireEvent.click(screen.getByRole('button', { name: 'Register' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('cost_per_seat must be >= 0');
    h.createLicense.mockResolvedValue(LIC);
    fireEvent.click(screen.getByRole('button', { name: 'Register' }));
    await waitFor(() => expect(h.createLicense).toHaveBeenCalled());
    const payload = h.createLicense.mock.calls[h.createLicense.mock.calls.length - 1][0] as { name: string; seats_total: number };
    expect(payload.name).toBe('Figma');
    expect(payload.seats_total).toBe(1);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Register License' })).toBeNull());
  });

  it('delete requires the in-app confirm before calling the API', async () => {
    renderLicenses();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Microsoft 365' }));
    expect(h.deleteLicense).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(h.deleteLicense).toHaveBeenCalled());
    expect(h.deleteLicense.mock.calls[0][0]).toBe('lic1');
  });
});
