import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
            <Route path="/tickets/:id" element={<div>ticket detail page</div>} />
            <Route path="/assets" element={<div>devices page</div>} />
            <Route path="/assets/:id" element={<div>device detail page</div>} />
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

  it('account menu shows name/role, shows portal link for staff (F12), sign out; opens and closes', async () => {
    expect(OPUS_PORTAL_AVAILABLE).toBe(true);
    setUser('AGENT');
    renderShell();
    fireEvent.click(await screen.findByRole('button', { name: /account: Ada Admin/i }));
    expect(await screen.findByText(/IT Support Engineer/)).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /go to my portal/i })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /account settings/i })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /sign out/i })).toBeTruthy();
    // Escape closes the account menu and focus returns to the trigger.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menuitem', { name: /account settings/i })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /account: Ada Admin/i }));
    // Re-opening after close still works.
    fireEvent.click(screen.getByRole('button', { name: /account: Ada Admin/i }));
    expect(screen.getByRole('menuitem', { name: /account settings/i })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /go to my portal/i })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /go to my portal/i }).getAttribute('href')).toBe('/portal');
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

describe('OpusShell phone bottom tab bar (#485)', () => {
  const origMatchMedia = window.matchMedia;

  function mockPhoneWidth() {
    window.matchMedia = ((query: string) => ({
      matches: query.includes('640'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }

  afterEach(() => {
    window.matchMedia = origMatchMedia;
  });

  it('staff admin gets Today/Tickets/Devices/Licenses + More; top strip unmounted', async () => {
    mockPhoneWidth();
    setUser('ADMIN');
    renderShell();
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    expect(nav.className).toContain('op-tabbar');
    // Exactly one Primary nav at phone width.
    expect(screen.getAllByRole('navigation', { name: 'Primary' })).toHaveLength(1);
    for (const label of ['Today', 'Tickets', 'Devices', 'Licenses']) {
      expect(within(nav).getByRole('link', { name: label })).toBeTruthy();
    }
    const more = within(nav).getByRole('button', { name: /more/i });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    // Remaining primaries live only in the sheet, not on the bar.
    expect(screen.queryByRole('link', { name: 'Dashboard' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Apps' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Reports' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Warranty' })).toBeNull();
  });

  it('non-staff drops the Licenses tab and never gets Dashboard/Apps/Reports, even in the sheet', async () => {
    mockPhoneWidth();
    setUser('EMPLOYEE');
    renderShell();
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    expect(nav.className).toContain('op-tabbar');
    for (const label of ['Today', 'Tickets', 'Devices']) {
      expect(within(nav).getByRole('link', { name: label })).toBeTruthy();
    }
    expect(within(nav).queryByRole('link', { name: 'Licenses' })).toBeNull();
    fireEvent.click(within(nav).getByRole('button', { name: /more/i }));
    const sheet = await screen.findByRole('dialog', { name: 'All pages' });
    expect(within(sheet).getByRole('link', { name: /Warranty/ })).toBeTruthy();
    expect(within(sheet).getByRole('link', { name: /People/ })).toBeTruthy();
    expect(within(sheet).getByRole('link', { name: /Requests/ })).toBeTruthy();
    expect(within(sheet).queryByRole('link', { name: /Dashboard/ })).toBeNull();
    expect(within(sheet).queryByRole('link', { name: /^Apps$/ })).toBeNull();
    expect(within(sheet).queryByRole('link', { name: /Reports/ })).toBeNull();
    expect(within(sheet).queryByRole('link', { name: /Licenses/ })).toBeNull();
  });

  it('More sheet lists remaining primaries + rest routes; Escape and scrim close with focus back', async () => {
    mockPhoneWidth();
    setUser('ADMIN');
    const { container } = renderShell();
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    const more = within(nav).getByRole('button', { name: /more/i });
    fireEvent.click(more);
    const sheet = await screen.findByRole('dialog', { name: 'All pages' });
    expect(more.getAttribute('aria-expanded')).toBe('true');
    for (const label of ['Dashboard', 'Warranty', 'People', 'Apps', 'Reports', 'Requests', 'Knowledge', 'CMDB', 'Audit Log', 'Masters', 'Settings']) {
      expect(within(sheet).getByRole('link', { name: new RegExp(label) })).toBeTruthy();
    }
    // Escape closes and returns focus to the More trigger.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'All pages' })).toBeNull();
    expect(document.activeElement).toBe(more);
    // Scrim click also closes (and refocuses the trigger).
    fireEvent.click(more);
    expect(await screen.findByRole('dialog', { name: 'All pages' })).toBeTruthy();
    fireEvent.click(container.querySelector('.op-sheet-scrim') as HTMLElement);
    expect(screen.queryByRole('dialog', { name: 'All pages' })).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it('sheet closes on route change when a sheet link is followed', async () => {
    mockPhoneWidth();
    setUser('ADMIN');
    renderShell();
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    fireEvent.click(within(nav).getByRole('button', { name: /more/i }));
    const sheet = await screen.findByRole('dialog', { name: 'All pages' });
    fireEvent.click(within(sheet).getByRole('link', { name: /Warranty/ }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'All pages' })).toBeNull());
  });

  it('marks Tickets aria-current="page" on /tickets/123 (sub-route)', async () => {
    mockPhoneWidth();
    setUser('ADMIN');
    renderShell('/tickets/123');
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    expect(await screen.findByText('ticket detail page')).toBeTruthy();
    expect(within(nav).getByRole('link', { name: 'Tickets' }).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('link', { name: 'Today' }).getAttribute('aria-current')).toBeNull();
  });

  it('marks Devices aria-current="page" on /assets/:id and Today on /', async () => {
    mockPhoneWidth();
    setUser('ADMIN');
    renderShell('/assets/abc-123');
    let nav = await screen.findByRole('navigation', { name: 'Primary' });
    expect(within(nav).getByRole('link', { name: 'Devices' }).getAttribute('aria-current')).toBe('page');
    cleanup();
    renderShell('/');
    nav = await screen.findByRole('navigation', { name: 'Primary' });
    expect(within(nav).getByRole('link', { name: 'Today' }).getAttribute('aria-current')).toBe('page');
  });

  // Gate round-2 regression: a phone->desktop crossing remounts .op-nav;
  // the fade + centering effects must re-run (phone in their deps) or the
  // new top strip gets no scroll listener and no active-item centering.
  it('phone->desktop crossing re-wires .op-nav scroll fade and centering', async () => {
    const scrollIntoViewSpy = vi.fn();
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoViewSpy as typeof HTMLElement.prototype.scrollIntoView;
    // Overflow metrics for the top strip only, so the centering effect
    // sees an overflowing nav the moment it mounts on the crossing.
    const isTopNav = function (this: HTMLElement) {
      return this.classList?.contains('op-nav') ?? false;
    };
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get() {
        return isTopNav.call(this as HTMLElement) ? 600 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        return isTopNav.call(this as HTMLElement) ? 200 : 0;
      },
    });
    // Controllable matchMedia: listeners registered for the phone query.
    let isPhone = true;
    const listeners = new Set<(e: MediaQueryListEvent) => void>();
    window.matchMedia = ((query: string) => ({
      get matches() {
        return query.includes('640') ? isPhone : false;
      },
      media: query,
      onchange: null,
      addListener: (cb: (e: MediaQueryListEvent) => void) => {
        if (query.includes('640')) listeners.add(cb);
      },
      removeListener: (cb: (e: MediaQueryListEvent) => void) => listeners.delete(cb),
      addEventListener: (_ev: string, cb: (e: MediaQueryListEvent) => void) => {
        if (query.includes('640')) listeners.add(cb);
      },
      removeEventListener: (_ev: string, cb: (e: MediaQueryListEvent) => void) => listeners.delete(cb),
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      setUser('ADMIN');
      renderShell('/');
      const tabbar = await screen.findByRole('navigation', { name: 'Primary' });
      expect(tabbar.className).toContain('op-tabbar');
      expect(tabbar.className).not.toContain('op-nav-fade');
      expect(scrollIntoViewSpy).not.toHaveBeenCalled();

      // Flip the viewport across the breakpoint: phone state clears and
      // the top .op-nav strip mounts in place of the tab bar.
      act(() => {
        isPhone = false;
        listeners.forEach((cb) => cb({ matches: false } as MediaQueryListEvent));
      });
      const nav = await screen.findByRole('navigation', { name: 'Primary' });
      expect(nav.className).toContain('op-nav');
      expect(nav.className).not.toContain('op-tabbar');
      // Active-item centering re-ran on the crossing (Today is current).
      expect(scrollIntoViewSpy).toHaveBeenCalledWith({ inline: 'center', block: 'nearest' });

      // Scroll listener is wired on the remounted nav: end position fades
      // left only, rest position fades right only (reviewer probe shape).
      nav.scrollLeft = 400;
      fireEvent.scroll(nav);
      expect(nav.className).toContain('op-nav-fade-left');
      expect(nav.className).not.toContain('op-nav-fade-right');
      nav.scrollLeft = 0;
      fireEvent.scroll(nav);
      expect(nav.className).toContain('op-nav-fade-right');
      expect(nav.className).not.toContain('op-nav-fade-left');
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollWidth;
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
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
