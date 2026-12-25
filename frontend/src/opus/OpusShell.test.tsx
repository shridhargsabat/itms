import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusShell, { OPUS_PORTAL_AVAILABLE } from './OpusShell';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const { mockRoles } = vi.hoisted(() => ({ mockRoles: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, getRoles: (...a: unknown[]) => mockRoles(...a) };
});
vi.mock('@/components/NotificationsBell', () => ({
  default: () => (
    <button type="button" aria-label="Notifications">
      bell
    </button>
  ),
}));
vi.mock('@/components/ThemeToggle', () => ({
  default: () => (
    <button type="button" aria-label="Toggle theme">
      theme
    </button>
  ),
}));
vi.mock('@/components/UpdateToast', () => ({ default: () => null }));

const ROLES = [
  { code: 'ADMIN', name: 'Administrator', description: '', tier: 'admin', is_system: true, active: true, user_count: 1 },
  { code: 'AGENT', name: 'IT Support Engineer', description: '', tier: 'staff', is_system: true, active: true, user_count: 1 },
  { code: 'EMPLOYEE', name: 'Employee', description: '', tier: 'requester', is_system: true, active: true, user_count: 1 },
];

function setUser(role: string) {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u1', email: 'a@x.com', name: 'Ada Admin', role, department: 'IT' }),
  );
}

function renderShell(path = '/') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<OpusShell />}>
            <Route path="/" element={<div>today page</div>} />
            <Route path="/analytics" element={<div>analytics page</div>} />
            <Route path="/tickets" element={<div>tickets page</div>} />
            <Route path="/assets" element={<div>devices page</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockRoles.mockResolvedValue(ROLES);
});

describe('OpusShell', () => {
  it('renders prototype-order primaries for an admin and keeps every route reachable via More', async () => {
    setUser('ADMIN');
    renderShell();
    for (const label of ['Today', 'Dashboard', 'Tickets', 'Devices', 'Warranty', 'Licenses', 'People', 'Reports']) {
      expect(await screen.findByRole('link', { name: label })).toBeTruthy();
    }
    // /apps has no route until F6 — the link must not render yet.
    expect(screen.queryByRole('link', { name: 'Apps' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /more/i }));
    for (const label of ['Requests', 'Knowledge', 'CMDB', 'Labels', 'Scan', 'Audit Log', 'Masters', 'Settings']) {
      expect(screen.getByRole('menuitem', { name: new RegExp(label) })).toBeTruthy();
    }
    // Escape closes the menu and focus returns to the trigger.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menuitem', { name: /Masters/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /more/i }));
  });

  it('hides admin/staff-gated links for an employee but keeps their routes reachable', async () => {
    setUser('EMPLOYEE');
    renderShell();
    expect(await screen.findByRole('link', { name: 'Today' })).toBeTruthy();
    // Dashboard (/analytics) is staff-tier data (insights/overview) — hidden.
    expect(screen.queryByRole('link', { name: 'Dashboard' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Licenses' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /more/i }));
    expect(screen.getByRole('menuitem', { name: /Requests/ })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Knowledge/ })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /Masters/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Settings/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Audit Log/ })).toBeNull();
  });

  it('marks Dashboard aria-current on /analytics for staff (F2)', async () => {
    setUser('AGENT');
    renderShell('/analytics');
    const link = await screen.findByRole('link', { name: 'Dashboard' });
    expect(link.getAttribute('aria-current')).toBe('page');
    expect(link.getAttribute('href')).toBe('/analytics');
  });

  it('account menu shows name/role, hides portal link while unavailable, sign out; opens and closes', async () => {
    expect(OPUS_PORTAL_AVAILABLE).toBe(false);
    setUser('AGENT');
    renderShell();
    fireEvent.click(await screen.findByRole('button', { name: /account: Ada Admin/i }));
    expect(await screen.findByText(/IT Support Engineer/)).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /go to my portal/i })).toBeNull();
    expect(screen.getByRole('menuitem', { name: /account settings/i })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /sign out/i })).toBeTruthy();
    // Escape closes the account menu and focus returns to the trigger.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menuitem', { name: /account settings/i })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /account: Ada Admin/i }));
    // Re-opening after close still works.
    fireEvent.click(screen.getByRole('button', { name: /account: Ada Admin/i }));
    expect(screen.getByRole('menuitem', { name: /account settings/i })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /go to my portal/i })).toBeNull();
  });

  it('hides the portal link for employees', async () => {
    setUser('EMPLOYEE');
    renderShell();
    fireEvent.click(await screen.findByRole('button', { name: /account: Ada Admin/i }));
    expect(screen.queryByRole('menuitem', { name: /go to my portal/i })).toBeNull();
  });
});
