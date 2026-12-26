import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Licenses from './Licenses';
import type { License } from '@/api/types';

// jsdom lacks scrollIntoView; the shared Select calls it when opening.
window.HTMLElement.prototype.scrollIntoView = vi.fn();

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);
afterEach(() => {
  licState.fail = false;
  mockDeleteLicense.mockReset();
  localStorage.clear();
  vi.restoreAllMocks();
});

function license(partial: Partial<License> & { id: string; name: string }): License {
  return {
    vendor: 'Acme',
    license_type: 'SUBSCRIPTION',
    seats_total: 10,
    seats_used: 6,
    cost_per_seat: 29304,
    cost_total: null,
    currency: 'INR',
    expiry_date: null,
    renewal_cost: null,
    notes: null,
    active: true,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...partial,
  };
}

// Nested buckets (backend semantics): expiring_30 ⊆ expiring_60 ⊆ expiring_90.
const licA = license({ id: 'a', name: 'Alpha Suite' });
const licB = license({ id: 'b', name: 'Beta Suite', currency: 'USD', cost_per_seat: 100 });
const licC = license({ id: 'c', name: 'Gamma Suite' });
const licD = license({ id: 'd', name: 'Delta Suite' });

const ALERTS = {
  expired: [licD],
  expiring_30: [licA],
  expiring_60: [licA, licB],
  expiring_90: [licA, licB, licC],
};

const licState = vi.hoisted(() => ({ fail: false }));
const mockDeleteLicense = vi.hoisted(() => vi.fn());
const mockGetLicenseDetail = vi.hoisted(() => vi.fn());
const mockRevokeSeat = vi.hoisted(() => vi.fn());
const mockAssignSeat = vi.hoisted(() => vi.fn());
const mockListUsers = vi.hoisted(() => vi.fn());

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getLicenses: (params?: { scope?: string }) =>
      licState.fail
        ? Promise.reject(new Error('403 Forbidden'))
        : params?.scope === 'expiring'
        ? Promise.resolve({ items: [licA, licB, licC], total: 3 })
        : params?.scope === 'expired'
          ? Promise.resolve({ items: [licD], total: 1 })
          : Promise.resolve({ items: [licA, licB, licC, licD], total: 4 }),
    getLicenseAlerts: () => Promise.resolve(ALERTS),
    getLicenseDetail: (...args: unknown[]) => mockGetLicenseDetail(...args),
    revokeSeat: (...args: unknown[]) => mockRevokeSeat(...args),
    assignSeat: (...args: unknown[]) => mockAssignSeat(...args),
    listUsers: (...args: unknown[]) => mockListUsers(...args),
    deleteLicense: (...args: unknown[]) => mockDeleteLicense(...args),
  };
});

beforeEach(() => {
  mockGetLicenseDetail.mockReset();
  mockGetLicenseDetail.mockResolvedValue({ license: licA, allocations: [] });
  mockListUsers.mockReset();
  mockListUsers.mockResolvedValue({ items: [], total: 0 });
  mockRevokeSeat.mockReset();
  mockAssignSeat.mockReset();
  mockAssignSeat.mockResolvedValue({});
});

function setUser(role: string) {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u1', email: 'a@x.com', name: 'A', role, department: 'IT' }),
  );
}

function renderLicenses(qc?: QueryClient) {
  setUser('ADMIN');
  return render(
    <QueryClientProvider client={qc ?? new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/licenses']}>
        <Licenses />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it('expiry KPI equals expired + expiring tab counts and each tab renders its badge count', async () => {
  renderLicenses();
  const kpi = await screen.findByText('Expiry alerts');
  const expiringTab = screen.getByRole('button', { name: /expiring ≤90d/i });
  const expiredTab = screen.getByRole('button', { name: /^expired \(/i });
  const n = (s: string | null) => Number(s!.match(/\((\d+)\)/)![1]);
  // Expired badge is stable pre/post fix — awaiting it settles the alerts query.
  await screen.findByRole('button', { name: /^expired \(1\)/i });
  const kpiValue = kpi.parentElement!.querySelector('.tabular-nums')!.textContent;
  expect(Number(kpiValue)).toBe(n(expiringTab.textContent) + n(expiredTab.textContent));
  fireEvent.click(expiringTab);
  expect((await screen.findAllByTestId('license-card')).length).toBe(n(expiringTab.textContent));
});

it('license cards show total cost, never a blank — total', async () => {
  renderLicenses();
  const cards = await screen.findAllByTestId('license-card');
  expect(cards.length).toBeGreaterThan(0);
  for (const c of cards) expect(c.textContent).not.toMatch(/— total/);
});

it('money renders via the shared helper: ₹ en-IN grouping, wasted grouped per currency', async () => {
  renderLicenses();
  const cards = await screen.findAllByTestId('license-card');
  // Beta Suite is USD 100/seat — its total/unused use its own currency, not INR.
  expect(cards[1].textContent).toContain('$100/seat');
  expect(cards[1].textContent).toContain('$1,000 total');
  // Wasted: INR 3 licences × 4 unused × ₹29,304 = ₹3,51,648 (en-IN) · USD $400.
  expect(screen.getByText('₹3,51,648 · $400')).toBeTruthy();
  expect(screen.queryByText(/INR 29,304/)).toBeNull();
});

it('KPI labels meet 12px minimum', async () => {
  renderLicenses();
  await screen.findByText('Utilization');
  expect(document.body.innerHTML).not.toMatch(/text-\[10px\]/);
});

it('fetch failure renders an error gate with Retry, not an empty register (#255)', async () => {
  licState.fail = true;
  renderLicenses();
  expect(await screen.findByText(/couldn't load licenses/i)).toBeInTheDocument();
  expect(screen.getByText(/403 forbidden/i)).toBeInTheDocument();
  expect(screen.queryByText('No licenses registered yet')).not.toBeInTheDocument();
  licState.fail = false;
  fireEvent.click(screen.getByRole('button', { name: /retry/i }));
  expect((await screen.findAllByTestId('license-card')).length).toBe(4);
});

it('license type badges use -700/-400 text pairs (GL-INV-FE-11)', async () => {
  renderLicenses();
  const badge = (await screen.findAllByText('Subscription'))[0];
  expect(badge.className).toContain('text-blue-700');
  expect(badge.className).toContain('dark:text-blue-400');
});

it('delete refresh invalidates the real metrics key, not the dead dashboard key (GL-CT-02)', async () => {
  mockDeleteLicense.mockResolvedValue(undefined);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  renderLicenses(qc);
  await screen.findAllByTestId('license-card');
  fireEvent.click(screen.getAllByTitle('Delete')[0]);
  fireEvent.click(await screen.findByRole('button', { name: /^confirm$/i }));
  await waitFor(() => expect(mockDeleteLicense).toHaveBeenCalled());
  await waitFor(() =>
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['metrics'] }),
  );
  expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ['dashboard'] });
});

// R3-FE-06 (#256): license-card delete Confirm is pending-guarded (a
// double-click fires one DELETE) and failures surface an inline alert.
// R3-FE-07 (#257): seat-revoke Confirm gets the same guard + alert.
describe('Licenses delete/revoke pending guards + error feedback (#256 #257)', () => {
  it('double-clicking delete Confirm fires the DELETE only once', async () => {
    let resolveDel!: (v: unknown) => void;
    mockDeleteLicense.mockReturnValue(new Promise((r) => { resolveDel = r; }));
    renderLicenses();
    await screen.findAllByTestId('license-card');
    fireEvent.click(screen.getAllByTitle('Delete')[0]);
    const confirm = await screen.findByRole('button', { name: /^confirm$/i });
    fireEvent.click(confirm);
    await waitFor(() => expect(mockDeleteLicense).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: /deleting/i })).toBeDisabled();
    fireEvent.click(confirm);
    expect(mockDeleteLicense).toHaveBeenCalledTimes(1);
    resolveDel(undefined);
  });

  it('failed delete renders an alert naming the failure', async () => {
    mockDeleteLicense.mockRejectedValue(new Error('license has active seats'));
    renderLicenses();
    await screen.findAllByTestId('license-card');
    fireEvent.click(screen.getAllByTitle('Delete')[0]);
    fireEvent.click(await screen.findByRole('button', { name: /^confirm$/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/couldn't delete license/i);
    expect(alert).toHaveTextContent('license has active seats');
  });

  async function openDetailWithAllocation() {
    mockGetLicenseDetail.mockResolvedValue({
      license: licA,
      allocations: [
        { id: 'al-1', license_id: 'a', user_id: 'u9', assigned_at: '', revoked_at: null, user_name: 'Priya Nair', user_email: 'priya@x.com' },
      ],
    });
    renderLicenses();
    await screen.findAllByTestId('license-card');
    fireEvent.click(screen.getByRole('button', { name: /alpha suite/i }));
    await screen.findByText('Priya Nair');
  }

  it('double-clicking revoke Confirm fires the POST only once', async () => {
    let resolveRevoke!: (v: unknown) => void;
    mockRevokeSeat.mockReturnValue(new Promise((r) => { resolveRevoke = r; }));
    await openDetailWithAllocation();
    fireEvent.click(await screen.findByRole('button', { name: /revoke/i }));
    const confirm = await screen.findByRole('button', { name: /^confirm$/i });
    fireEvent.click(confirm);
    await waitFor(() => expect(mockRevokeSeat).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: /revoking/i })).toBeDisabled();
    fireEvent.click(confirm);
    expect(mockRevokeSeat).toHaveBeenCalledTimes(1);
    resolveRevoke({});
  });

  it('failed revoke renders an alert inside the modal', async () => {
    mockRevokeSeat.mockRejectedValue(new Error('seat already revoked'));
    await openDetailWithAllocation();
    fireEvent.click(await screen.findByRole('button', { name: /revoke/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^confirm$/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/couldn't revoke seat/i);
    expect(alert).toHaveTextContent('seat already revoked');
  });
});

// #258 (R3-FE-08): the seat picker must offer only ACTIVE, unallocated
// users (the backend 404s/400s otherwise), and a failed assign must
// surface in the modal instead of failing silently.
describe('Licenses seat picker (#258)', () => {
  const USERS = [
    { id: 'u-active', email: 'active@x.com', name: 'Active Amina', role: 'EMPLOYEE', department: 'IT', active: true, created_at: '' },
    { id: 'u-inactive', email: 'gone@x.com', name: 'Inactive Ivan', role: 'EMPLOYEE', department: 'IT', active: false, created_at: '' },
    { id: 'u9', email: 'priya@x.com', name: 'Priya Nair', role: 'EMPLOYEE', department: 'IT', active: true, created_at: '' },
  ];

  async function openAssignPicker() {
    mockGetLicenseDetail.mockResolvedValue({
      license: licA,
      allocations: [
        { id: 'al-1', license_id: 'a', user_id: 'u9', assigned_at: '', revoked_at: null, user_name: 'Priya Nair', user_email: 'priya@x.com' },
      ],
    });
    mockListUsers.mockResolvedValue({ items: USERS, total: USERS.length });
    renderLicenses();
    await screen.findAllByTestId('license-card');
    fireEvent.click(screen.getByRole('button', { name: /alpha suite/i }));
    fireEvent.click(await screen.findByRole('button', { name: /assign seat/i }));
    // Picker trigger shows its placeholder while no user is chosen.
    fireEvent.click(await screen.findByText(/choose a user/i));
  }

  it('offers only active, unallocated users', async () => {
    await openAssignPicker();
    expect(await screen.findByRole('option', { name: /active amina/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /inactive ivan/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /priya nair/i })).not.toBeInTheDocument();
  });

  it('failed assign renders an alert inside the modal', async () => {
    mockAssignSeat.mockRejectedValue(new Error('user is inactive'));
    await openAssignPicker();
    fireEvent.click(await screen.findByRole('option', { name: /active amina/i }));
    fireEvent.click(screen.getByRole('button', { name: /^assign$/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/couldn't assign seat/i);
    expect(alert).toHaveTextContent('user is inactive');
    expect(mockAssignSeat.mock.calls[0][0]).toBe('a');
    expect(mockAssignSeat.mock.calls[0][1]).toBe('u-active');
  });
});
