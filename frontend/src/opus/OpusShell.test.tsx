import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusShell, { OPUS_PORTAL_AVAILABLE, navEdgeFades, shouldDismissSheet } from './OpusShell';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const { mockRoles, mockMe, mockMetrics } = vi.hoisted(() => ({ mockRoles: vi.fn(), mockMe: vi.fn(), mockMetrics: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getRoles: (...a: unknown[]) => mockRoles(...a),
    getDashboardMetrics: (...a: unknown[]) => mockMetrics(...a),
    me: (...a: unknown[]) => mockMe(...a),
  };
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

function metricsWith(open_tickets: number) {
  return {
    overdue_tickets: 0, asset_count: 42, open_tickets, high_priority_count: 1, in_stock_count: 15,
    warranty_alerts_count: 0, onboarding_overdue: 0, open_requests: 0, license_alerts: 0,
    tickets_by_priority: [], assets_by_status: [],
  };
}

function renderShell(path = '/', qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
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
            <Route path="/requests" element={<div>requests page</div>} />
            <Route path="/kb" element={<div>knowledge page</div>} />
            <Route path="/scan" element={<div>scan page</div>} />
            <Route path="/labels" element={<div>labels page</div>} />
            <Route path="/cmdb" element={<div>cmdb page</div>} />
            <Route path="/audit" element={<div>audit page</div>} />
            <Route path="/masters" element={<div>masters page</div>} />
            <Route path="/masters/:id" element={<div>masters detail page</div>} />
            <Route path="/settings" element={<div>settings page</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockRoles.mockResolvedValue(ROLES);
  // Default: me() offline — shells fall back to the cached snapshot
  // (existing setUser cases). Identity-from-me cases override per-test.
  mockMe.mockRejectedValue(new TypeError('Failed to fetch'));
  mockMetrics.mockResolvedValue(metricsWith(0));
  localStorage.clear();
});

describe('OpusShell', () => {
  it('wraps the top-bar row in the shared page container (audit #20)', async () => {
    setUser('ADMIN');
    const { container } = renderShell();
    await screen.findByRole('link', { name: 'Today' });
    const inner = container.querySelector('.op-topbar-inner');
    expect(inner).toBeTruthy();
    // Brand (left edge) and account bar-end (right edge) live INSIDE the
    // container so they line up with the <main> content edges.
    expect(inner?.querySelector('.op-brand')).toBeTruthy();
    expect(inner?.querySelector('.op-bar-end')).toBeTruthy();
    expect(inner?.closest('header.op-topbar')).toBeTruthy();
  });

  // F1 (QA t_6bf024ad): at scrolling-nav widths (~900-1000px) the More
  // trigger sat at the tail of the .op-nav scroller, clipped past its
  // visible edge — invisible and un-hit-testable at rest, and the only
  // entry to the secondary routes. The trigger now lives in a pinned
  // slot OUTSIDE the scroller (sibling in .op-topbar-inner, before the
  // bar-end), so it is always reachable; primary order/active state
  // (#516) and the phone .op-sheet path are unchanged.
  it('pins the desktop More trigger outside the .op-nav scroller (F1)', async () => {
    setUser('ADMIN');
    const { container } = renderShell();
    await screen.findByRole('link', { name: 'Today' });
    const trigger = screen.getByRole('button', { name: /more/i });
    const nav = container.querySelector('nav.op-nav');
    const inner = container.querySelector('.op-topbar-inner');
    expect(nav).toBeTruthy();
    expect(nav?.contains(trigger)).toBe(false);
    expect(inner?.contains(trigger)).toBe(true);
    expect(inner?.querySelector('.op-nav-more')?.contains(trigger)).toBe(true);
    // DOM order preserved: primaries -> pinned More -> bell/account end.
    const barEnd = inner?.querySelector('.op-bar-end');
    expect(barEnd?.contains(trigger)).toBe(false);
    expect(barEnd).toBeTruthy();
    expect(trigger.compareDocumentPosition(barEnd!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(nav!.contains(barEnd!)).toBe(false);
  });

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

  // Identity-from-/auth/me (PWA cookie session with no USER_KEY cache):
  // the shell must render as the live user, not a guest.
  it('no USER_KEY + me() ADMIN → staff nav + Administration group + name initials', async () => {
    mockMe.mockResolvedValue({ id: 'u1', email: 'ada@x.com', name: 'Ada Admin', role: 'ADMIN', department: 'IT' });
    renderShell();
    expect(await screen.findByRole('link', { name: 'Dashboard' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Apps' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Reports' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Licenses' })).toBeTruthy();
    // Avatar initials from the live name — never the literal '?'.
    const account = screen.getByRole('button', { name: /Account: Ada Admin/ });
    expect(account.querySelector('.op-face')?.textContent).toBe('AD');
    // Administration group reachable via the nav More menu.
    fireEvent.click(screen.getByRole('button', { name: /more/i }));
    for (const label of ['Audit Log', 'Masters', 'Settings']) {
      expect(screen.getByRole('menuitem', { name: new RegExp(label) })).toBeTruthy();
    }
  });

  it('me() offline + cache present → cached user used', async () => {
    setUser('ADMIN');
    renderShell();
    expect(await screen.findByRole('link', { name: 'Dashboard' })).toBeTruthy();
  });

  it('no USER_KEY + me() EMPLOYEE → staff nav still hidden (fail-closed)', async () => {
    mockMe.mockResolvedValue({ id: 'u2', email: 'emp@x.com', name: 'Erin Employee', role: 'EMPLOYEE', department: 'Ops' });
    renderShell();
    expect(await screen.findByRole('link', { name: 'Today' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Dashboard' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Licenses' })).toBeNull();
    const account = await screen.findByRole('button', { name: /Account: Erin Employee/ });
    expect(account.querySelector('.op-face')?.textContent).toBe('ER');
  });

  it('me() resolves ADMIN while localStorage.setItem throws → staff nav + initials, no bounce', async () => {
    // Real me() is mocked here, but the shell path must stay renderable
    // when storage writes fail (evicted/private-mode PWA): useMe treats
    // the resolved live user as authoritative regardless of cache
    // writability — the best-effort cacheUser guard itself is covered
    // in client.session.test.ts with the real me().
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError');
    });
    mockMe.mockResolvedValue({ id: 'u1', email: 'ada@x.com', name: 'Ada Admin', role: 'ADMIN', department: 'IT' });
    try {
      renderShell();
      expect(await screen.findByRole('link', { name: 'Dashboard' })).toBeTruthy();
      const account = screen.getByRole('button', { name: /Account: Ada Admin/ });
      expect(account.querySelector('.op-face')?.textContent).toBe('AD');
    } finally {
      setItem.mockRestore();
    }
  });

  it('unknown identity renders the user glyph, never a literal ? avatar', async () => {
    renderShell();
    const account = await screen.findByRole('button', { name: /Account:/ });
    const face = account.querySelector('.op-face');
    expect(face?.textContent).not.toContain('?');
    expect(face?.querySelector('svg')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Dashboard' })).toBeNull();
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

  // Audit #5: pages living under the desktop More menu must light the
  // More trigger up (parity with the phone tab bar) and name the
  // current page on it — previously no nav item showed active at all.
  it.each([
    ['/requests', 'Requests'],
    ['/kb', 'Knowledge'],
    ['/scan', 'Scan'],
    ['/labels', 'Labels'],
    ['/cmdb', 'CMDB'],
    ['/audit', 'Audit Log'],
    ['/masters', 'Masters'],
    ['/settings', 'Settings'],
  ])('desktop More trigger is active and names the current page on %s (%s) (audit #5)', async (path, label) => {
    setUser('ADMIN');
    renderShell(path);
    expect(await screen.findByRole('link', { name: 'Today' })).toBeTruthy();
    const trigger = screen.getByRole('button', { name: new RegExp(label, 'i') });
    expect(trigger.className).toContain('op-navlink');
    expect(trigger.className).toContain('on');
    expect(trigger.getAttribute('aria-current')).toBe('page');
    expect(trigger.textContent).toContain(label);
    // No primary claims current on a More page.
    expect(screen.getByRole('link', { name: 'Today' }).getAttribute('aria-current')).toBeNull();
    expect(screen.getByRole('link', { name: 'Tickets' }).getAttribute('aria-current')).toBeNull();
  });

  it('desktop More trigger stays plain “More” on a primary route (audit #5)', async () => {
    setUser('ADMIN');
    renderShell('/tickets');
    expect(await screen.findByText('tickets page')).toBeTruthy();
    const trigger = screen.getByRole('button', { name: /more/i });
    expect(trigger.className).not.toContain('on');
    expect(trigger.getAttribute('aria-current')).toBeNull();
    expect(trigger.textContent?.trim()).toBe('More');
  });

  it('desktop More trigger names the page on a sub-route of a More page (audit #5)', async () => {
    setUser('ADMIN');
    renderShell('/masters/abc-123');
    expect(await screen.findByRole('link', { name: 'Today' })).toBeTruthy();
    const trigger = screen.getByRole('button', { name: /masters/i });
    expect(trigger.className).toContain('on');
    expect(trigger.getAttribute('aria-current')).toBe('page');
    expect(trigger.textContent).toContain('Masters');
  });

  it('open desktop More menu marks the current page row (audit #5)', async () => {
    setUser('ADMIN');
    renderShell('/settings');
    expect(await screen.findByRole('link', { name: 'Today' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /settings/i }));
    const settings = screen.getByRole('menuitem', { name: /settings/i });
    expect(settings.getAttribute('aria-current')).toBe('page');
    expect(settings.className).toContain('on');
    const masters = screen.getByRole('menuitem', { name: /masters/i });
    expect(masters.getAttribute('aria-current')).toBeNull();
    expect(masters.className).not.toContain('on');
  });

  it('employee on /requests still gets the active More trigger (audit #5)', async () => {
    setUser('EMPLOYEE');
    renderShell('/requests');
    expect(await screen.findByRole('link', { name: 'Today' })).toBeTruthy();
    const trigger = screen.getByRole('button', { name: /requests/i });
    expect(trigger.className).toContain('on');
    expect(trigger.getAttribute('aria-current')).toBe('page');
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

  // D6: the Tickets nav item carries the open-ticket count from the
  // shared ['metrics'] query (Calm/Neu parity), hidden at 0. The pill
  // is aria-hidden, so the link's accessible name stays "Tickets".
  it('shows the open-ticket count on Tickets when > 0, accessible name unchanged', async () => {
    mockMetrics.mockResolvedValue(metricsWith(7));
    setUser('ADMIN');
    renderShell();
    const link = await screen.findByRole('link', { name: 'Tickets' });
    await waitFor(() => expect(link.querySelector('.op-count')?.textContent).toBe('7'));
    expect(link.getAttribute('href')).toBe('/tickets');
    expect(link.querySelector('.op-count')?.getAttribute('aria-hidden')).toBe('true');
    // No other primary carries a count pill.
    expect(screen.getByRole('link', { name: 'Today' }).querySelector('.op-count')).toBeNull();
  });

  it('hides the open-ticket count at 0', async () => {
    setUser('ADMIN');
    renderShell();
    const link = await screen.findByRole('link', { name: 'Tickets' });
    await waitFor(() => expect(mockMetrics).toHaveBeenCalled());
    expect(link.querySelector('.op-count')).toBeNull();
    expect(link.textContent).toBe('Tickets');
  });

  it('reuses a cached [metrics] query instead of fetching again (no extra request)', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(['metrics'], metricsWith(3));
    setUser('ADMIN');
    renderShell('/', qc);
    const link = await screen.findByRole('link', { name: 'Tickets' });
    await waitFor(() => expect(link.querySelector('.op-count')?.textContent).toBe('3'));
    expect(mockMetrics).not.toHaveBeenCalled();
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

  it('shows the open-ticket count on the Tickets tab when > 0 (D6)', async () => {
    mockPhoneWidth();
    mockMetrics.mockResolvedValue(metricsWith(7));
    setUser('ADMIN');
    renderShell();
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    const link = within(nav).getByRole('link', { name: 'Tickets' });
    await waitFor(() => expect(link.querySelector('.op-count')?.textContent).toBe('7'));
    expect(link.querySelector('.op-count')?.getAttribute('aria-hidden')).toBe('true');
  });

  // Gate regression: the phone badge sits inside .op-tab, whose
  // `.op-tab span` label rule caps spans at the tab/icon width
  // (max-width: 100%; overflow: hidden) — a 2-digit count must not
  // be clipped to one digit. The badge carries an inline exemption
  // (maxWidth/overflow cleared) so it sizes to its full text.
  it('renders a 2-digit count in full on the Tickets tab (no .op-tab span clip)', async () => {
    mockPhoneWidth();
    mockMetrics.mockResolvedValue(metricsWith(12));
    setUser('ADMIN');
    renderShell();
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    const link = within(nav).getByRole('link', { name: 'Tickets' });
    await waitFor(() => expect(link.querySelector('.op-count')?.textContent).toBe('12'));
    const badge = link.querySelector<HTMLElement>('.op-count');
    expect(badge).toBeTruthy();
    expect(badge?.style.maxWidth).toBe('none');
    expect(badge?.style.overflow).toBe('visible');
    // N2: the pill anchors at the icon's upper-right (left/top), not
    // right-anchored across the glyph, so the Tickets icon stays visible.
    expect(badge?.className).toContain('left-3');
    expect(badge?.className).toContain('-top-2');
    expect(badge?.className).not.toContain('-right-2');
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

  it('sheet routes render as 2-column grid tiles, with the active route tinted', async () => {
    mockPhoneWidth();
    setUser('ADMIN');
    renderShell('/analytics');
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    fireEvent.click(within(nav).getByRole('button', { name: /more/i }));
    const sheet = await screen.findByRole('dialog', { name: 'All pages' });
    expect(sheet.querySelectorAll('.op-sheet-grid').length).toBeGreaterThan(0);
    expect(sheet.querySelectorAll('.op-sheet-row')).toHaveLength(0);
    const dashboard = within(sheet).getByRole('link', { name: /Dashboard/ });
    expect(dashboard.className).toContain('op-sheet-tile');
    expect(dashboard.className).toContain('on');
    expect(dashboard.getAttribute('aria-current')).toBe('page');
    const warranty = within(sheet).getByRole('link', { name: /Warranty/ });
    expect(warranty.className).toContain('op-sheet-tile');
    expect(warranty.className).not.toContain('on');
    expect(warranty.getAttribute('aria-current')).toBeNull();
  });

  it('dragging the sheet header past 30% dismisses it and refocuses More', async () => {
    mockPhoneWidth();
    setUser('ADMIN');
    renderShell();
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    const more = within(nav).getByRole('button', { name: /more/i });
    fireEvent.click(more);
    const sheet = await screen.findByRole('dialog', { name: 'All pages' });
    // jsdom reports no layout height; stub the sheet at 400px so the
    // 30% threshold (120px) is what release is judged against.
    Object.defineProperty(sheet, 'offsetHeight', { value: 400, configurable: true });
    const zone = sheet.querySelector('.op-sheet-dragzone') as HTMLElement;
    fireEvent.pointerDown(zone, { pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(zone, { pointerId: 1, clientY: 300 });
    expect(sheet.style.transform).toContain('translateY(200px)');
    fireEvent.pointerUp(zone, { pointerId: 1, clientY: 300 });
    expect(screen.queryByRole('dialog', { name: 'All pages' })).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  // Gate round-2 regression (PR #505): a drag-dismiss sets
  // suppressClickRef; if that stale flag survives the close, the FIRST
  // Close tap after reopening is swallowed and the sheet stays open.
  it('after drag-dismiss, reopening then tapping Close once closes the sheet', async () => {
    mockPhoneWidth();
    setUser('ADMIN');
    renderShell();
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    const more = within(nav).getByRole('button', { name: /more/i });
    fireEvent.click(more);
    const sheet = await screen.findByRole('dialog', { name: 'All pages' });
    Object.defineProperty(sheet, 'offsetHeight', { value: 400, configurable: true });
    const zone = sheet.querySelector('.op-sheet-dragzone') as HTMLElement;
    fireEvent.pointerDown(zone, { pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(zone, { pointerId: 1, clientY: 300 });
    fireEvent.pointerUp(zone, { pointerId: 1, clientY: 300 });
    expect(screen.queryByRole('dialog', { name: 'All pages' })).toBeNull();
    // Reopen and tap Close as the very first interaction: it must close
    // on that first tap, not be eaten by the drag's click suppression.
    fireEvent.click(more);
    const reopened = await screen.findByRole('dialog', { name: 'All pages' });
    fireEvent.click(within(reopened).getByRole('button', { name: 'Close all pages' }));
    expect(screen.queryByRole('dialog', { name: 'All pages' })).toBeNull();
  });

  it('a short drag snaps back, and its trailing click cannot fire the Close button', async () => {
    mockPhoneWidth();
    setUser('ADMIN');
    renderShell();
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    fireEvent.click(within(nav).getByRole('button', { name: /more/i }));
    const sheet = await screen.findByRole('dialog', { name: 'All pages' });
    Object.defineProperty(sheet, 'offsetHeight', { value: 400, configurable: true });
    const zone = sheet.querySelector('.op-sheet-dragzone') as HTMLElement;
    // Dispatch pointer events with explicit timestamps so the 40px move
    // reads as a slow drag (0.25px/ms), not a flick — jsdom stamps
    // fireEvent events from its own clock, which varies by machine speed.
    const pointer = (type: string, clientY: number, timeStamp: number) => {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
      Object.defineProperty(ev, 'pointerId', { value: 1 });
      Object.defineProperty(ev, 'timeStamp', { value: timeStamp });
      act(() => {
        zone.dispatchEvent(ev);
      });
    };
    pointer('pointerdown', 100, 1000);
    pointer('pointermove', 140, 1160);
    pointer('pointerup', 140, 1320);
    // 40px of 400px is below the 30% threshold: sheet stays, transform reset.
    expect(screen.getByRole('dialog', { name: 'All pages' })).toBeTruthy();
    expect(sheet.style.transform).toBe('');
    // The click trailing that drag is suppressed (it must not close via
    // the X button); the next, genuine click still closes.
    const close = within(sheet).getByRole('button', { name: 'Close all pages' });
    fireEvent.click(close);
    expect(screen.getByRole('dialog', { name: 'All pages' })).toBeTruthy();
    fireEvent.click(close);
    expect(screen.queryByRole('dialog', { name: 'All pages' })).toBeNull();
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

describe('OpusShell html canvas paint attribute', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-opus-shell');
  });

  it('sets data-opus-shell="workspace" on <html> while mounted, removes it on unmount', async () => {
    setUser('ADMIN');
    const { unmount } = renderShell();
    await screen.findByRole('link', { name: 'Today' });
    expect(document.documentElement.getAttribute('data-opus-shell')).toBe('workspace');
    unmount();
    expect(document.documentElement.getAttribute('data-opus-shell')).toBeNull();
  });

  it('restores the previous data-opus-shell value on unmount', async () => {
    document.documentElement.setAttribute('data-opus-shell', 'portal');
    setUser('ADMIN');
    const { unmount } = renderShell();
    await screen.findByRole('link', { name: 'Today' });
    expect(document.documentElement.getAttribute('data-opus-shell')).toBe('workspace');
    unmount();
    expect(document.documentElement.getAttribute('data-opus-shell')).toBe('portal');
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

describe('shouldDismissSheet', () => {
  it('dismisses only past 30% of the sheet height, not at it', () => {
    expect(shouldDismissSheet(121, 400)).toBe(true);
    expect(shouldDismissSheet(120, 400)).toBe(false);
    expect(shouldDismissSheet(119, 400)).toBe(false);
    expect(shouldDismissSheet(40, 400)).toBe(false);
  });

  it('dismisses on a fast downward flick after 24px of travel', () => {
    expect(shouldDismissSheet(40, 400, 0.5)).toBe(true);
    expect(shouldDismissSheet(40, 400, 0.49)).toBe(false);
    // Below the 24px travel floor a fast flick is just a jittery tap.
    expect(shouldDismissSheet(23, 400, 2)).toBe(false);
    expect(shouldDismissSheet(24, 400, 0.5)).toBe(true);
  });

  it('never dismisses on upward, zero, or non-finite drags', () => {
    expect(shouldDismissSheet(-50, 400, 2)).toBe(false);
    expect(shouldDismissSheet(0, 400, 2)).toBe(false);
    expect(shouldDismissSheet(Number.NaN, 400, 2)).toBe(false);
    expect(shouldDismissSheet(200, Number.NaN)).toBe(false);
    expect(shouldDismissSheet(200, 0)).toBe(false);
    expect(shouldDismissSheet(200, 400, Number.NaN)).toBe(true);
  });
});
