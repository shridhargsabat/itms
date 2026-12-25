import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusShell, { OPUS_PORTAL_AVAILABLE, navEdgeFades } from './OpusShell';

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
            <Route path="/apps" element={<div>apps page</div>} />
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
    for (const label of ['Today', 'Dashboard', 'Tickets', 'Devices', 'Warranty', 'Licenses', 'People', 'Apps', 'Reports']) {
      expect(await screen.findByRole('link', { name: label })).toBeTruthy();
    }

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
    // Dashboard (/analytics), Apps (/apps) and Reports (/reports) are staff-tier data — hidden.
    expect(screen.queryByRole('link', { name: 'Dashboard' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Apps' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Reports' })).toBeNull();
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

  it('marks Apps aria-current on /apps for staff (F6)', async () => {
    setUser('AGENT');
    renderShell('/apps');
    const link = await screen.findByRole('link', { name: 'Apps' });
    expect(link.getAttribute('aria-current')).toBe('page');
    expect(link.getAttribute('href')).toBe('/apps');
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

  it('fades only the overflowing edge(s) of the phone nav on scroll', async () => {
    setUser('ADMIN');
    renderShell();
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    Object.defineProperties(nav, {
      scrollWidth: { value: 600, configurable: true },
      clientWidth: { value: 200, configurable: true },
    });
    nav.scrollLeft = 0;
    fireEvent.scroll(nav);
    expect(nav.className).toContain('op-nav-fade-right');
    expect(nav.className).not.toContain('op-nav-fade-left');

    nav.scrollLeft = 200;
    fireEvent.scroll(nav);
    expect(nav.className).toContain('op-nav-fade-left');
    expect(nav.className).toContain('op-nav-fade-right');

    nav.scrollLeft = 400;
    fireEvent.scroll(nav);
    expect(nav.className).toContain('op-nav-fade-left');
    expect(nav.className).not.toContain('op-nav-fade-right');
  });

  it('centers the active item on route change when the nav overflows', async () => {
    const spy = vi.fn();
    const orig = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = spy as typeof HTMLElement.prototype.scrollIntoView;
    try {
      setUser('ADMIN');
      renderShell('/');
      const nav = await screen.findByRole('navigation', { name: 'Primary' });
      Object.defineProperties(nav, {
        scrollWidth: { value: 600, configurable: true },
        clientWidth: { value: 200, configurable: true },
      });
      fireEvent.click(await screen.findByRole('link', { name: 'Tickets' }));
      expect(await screen.findByText('tickets page')).toBeTruthy();
      expect(spy).toHaveBeenCalledWith({ inline: 'center', block: 'nearest' });
    } finally {
      HTMLElement.prototype.scrollIntoView = orig;
    }
  });
});

describe('navEdgeFades', () => {
  it('fades right only at rest, both mid-scroll, left only at the end', () => {
    expect(navEdgeFades(0, 200, 600)).toEqual({ left: false, right: true });
    expect(navEdgeFades(200, 200, 600)).toEqual({ left: true, right: true });
    expect(navEdgeFades(400, 200, 600)).toEqual({ left: true, right: false });
  });

  it('fades neither edge when the nav does not overflow (desktop)', () => {
    expect(navEdgeFades(0, 900, 600)).toEqual({ left: false, right: false });
    expect(navEdgeFades(0, 600, 600)).toEqual({ left: false, right: false });
    // 1px tolerance: a sub-pixel remainder is not an overflow.
    expect(navEdgeFades(0, 599, 600)).toEqual({ left: false, right: false });
  });

  it('tolerates 1px at either boundary and rejects non-finite metrics', () => {
    expect(navEdgeFades(1, 200, 600)).toEqual({ left: false, right: true });
    expect(navEdgeFades(399, 200, 600)).toEqual({ left: true, right: false });
    expect(navEdgeFades(Number.NaN, 200, 600)).toEqual({ left: false, right: false });
    expect(navEdgeFades(0, Number.NaN, 600)).toEqual({ left: false, right: false });
  });
});
