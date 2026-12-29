import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpusPortalGate, PORTAL_CHANGELOG_ROUTE, PORTAL_ROUTES, shouldRedirectToPortal } from './OpusPortalShell';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

window.HTMLElement.prototype.scrollIntoView = vi.fn();

const h = vi.hoisted(() => ({ getRoles: vi.fn(), family: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, getRoles: (...a: unknown[]) => h.getRoles(...a) };
});
vi.mock('@/views/familyRegistry', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/views/familyRegistry')>();
  return { ...mod, useThemeFamily: () => h.family() };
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
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'a@x.com', name: 'Ada Admin', role, department: 'IT' }));
}

function renderPortal(path = '/portal') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<OpusPortalGate />}>
            <Route path="/portal" element={<div>portal home</div>} />
            <Route path="/portal/tickets" element={<div>portal tickets</div>} />
            <Route path="/portal/assets" element={<div>portal assets</div>} />
            <Route path="/portal/warranty" element={<div>portal cover</div>} />
            <Route path="/portal/licenses" element={<div>portal licenses</div>} />
            <Route path="/portal/team" element={<div>portal team</div>} />
            <Route path="/portal/apps" element={<div>portal apps</div>} />
          </Route>
          <Route path="/" element={<div>workspace home</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  h.getRoles.mockResolvedValue(ROLES);
  h.family.mockReturnValue('opus');
});

describe('PORTAL_ROUTES', () => {
  it('pins the 7 portal keys/paths/labels in prototype order', () => {
    expect(PORTAL_ROUTES.map((r) => [r.key, r.path, r.label])).toEqual([
      ['PORTAL_HOME', '/portal', 'Home'],
      ['PORTAL_TICKETS', '/portal/tickets', 'My requests'],
      ['PORTAL_ASSETS', '/portal/assets', 'My devices'],
      ['PORTAL_WARRANTY', '/portal/warranty', 'Repairs and cover'],
      ['PORTAL_LICENSES', '/portal/licenses', 'My software'],
      ['PORTAL_TEAM', '/portal/team', 'My team'],
      ['PORTAL_APPS', '/portal/apps', 'Can I use it?'],
    ]);
    // Changelog is sheet-only (PORTAL_CHANGELOG_ROUTE), NOT a portal route:
    // the pinned table + desktop nav stay portal-scoped.
    expect(PORTAL_ROUTES.map((r) => r.path)).not.toContain('/changelog');
    expect([PORTAL_CHANGELOG_ROUTE.key, PORTAL_CHANGELOG_ROUTE.path, PORTAL_CHANGELOG_ROUTE.label]).toEqual([
      'CHANGELOG',
      '/changelog',
      'Changelog',
    ]);
  });
});

describe('OpusPortalGate', () => {
  it('renders the portal shell for opus', async () => {
    setUser('EMPLOYEE');
    renderPortal();
    expect(await screen.findByText('portal home')).toBeTruthy();
  });

  it('redirects a non-opus family to /', async () => {
    h.family.mockReturnValue('calm');
    setUser('EMPLOYEE');
    renderPortal('/portal/tickets');
    expect(await screen.findByText('workspace home')).toBeTruthy();
    expect(screen.queryByText('portal tickets')).toBeNull();
  });
});

describe('shouldRedirectToPortal (AppShell requester guard)', () => {
  const base = { family: 'opus', pathname: '/', signedIn: true, rolesFetched: true, staff: false };
  it('redirects non-staff opus workspace paths to portal', () => {
    expect(shouldRedirectToPortal(base)).toBe(true);
    expect(shouldRedirectToPortal({ ...base, pathname: '/tickets' })).toBe(true);
    expect(shouldRedirectToPortal({ ...base, pathname: '/settings' })).toBe(true);
  });
  it('never redirects staff, other families, signed-out, or roles-pending', () => {
    expect(shouldRedirectToPortal({ ...base, staff: true })).toBe(false);
    expect(shouldRedirectToPortal({ ...base, family: 'glass' })).toBe(false);
    expect(shouldRedirectToPortal({ ...base, signedIn: false })).toBe(false);
    expect(shouldRedirectToPortal({ ...base, rolesFetched: false })).toBe(false);
  });
  it('exempts portal/account/notifications/offline/changelog (no loop)', () => {
    for (const p of ['/portal', '/portal/tickets', '/account', '/notifications', '/offline', '/changelog']) {
      expect(shouldRedirectToPortal({ ...base, pathname: p })).toBe(false);
    }
    expect(shouldRedirectToPortal({ ...base, pathname: '/portalish' })).toBe(true);
    expect(shouldRedirectToPortal({ ...base, pathname: '/changelogx' })).toBe(true);
  });
});

describe('OpusPortalShell', () => {
  it('shows all 7 nav links with aria-current on the active route', async () => {
    setUser('EMPLOYEE');
    renderPortal('/portal/assets');
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    for (const label of ['Home', 'My requests', 'My devices', 'Repairs and cover', 'My software', 'My team', 'Can I use it?']) {
      expect(within(nav).getByRole('link', { name: label })).toBeTruthy();
    }
    expect(within(nav).getByRole('link', { name: 'My devices' }).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('link', { name: 'Home' }).getAttribute('aria-current')).toBeNull();
    expect(await screen.findByText('portal assets')).toBeTruthy();
  });

  it('portal bar: Desk Agent brand mark + ITMS/Self Service name, quiet bell kept, portal scope + flush home main', async () => {
    setUser('EMPLOYEE');
    const { container } = renderPortal('/portal');
    expect(await screen.findByText('portal home')).toBeTruthy();
    const brand = screen.getByRole('link', { name: /ITMS Self Service portal home/i });
    expect(brand.getAttribute('href')).toBe('/portal');
    expect(brand.className).toContain('op-p-brand');
    expect(brand.textContent).toContain('ITMS');
    expect(brand.textContent).toContain('Self Service');
    const mark = brand.querySelector('img');
    expect(mark?.getAttribute('src')).toBe('/favicon.svg');
    expect(screen.getByRole('button', { name: /notifications/i })).toBeTruthy();
    const root = container.querySelector('.op-portal');
    expect(root).toBeTruthy();
    expect(root?.querySelector('header.op-p-bar')).toBeTruthy();
    expect(root?.querySelector('main.op-p-main.flush')).toBeTruthy();
    cleanup();
    renderPortal('/portal/tickets');
    expect(await screen.findByText('portal tickets')).toBeTruthy();
    expect(document.querySelector('main.op-p-main.flush')).toBeNull();
    expect(document.querySelector('main.op-p-main')).toBeTruthy();
  });

  it('account menu: staff gets Go to my workspace; employees do not', async () => {
    setUser('AGENT');
    renderPortal();
    fireEvent.click(await screen.findByRole('button', { name: /account: Ada Admin/i }));
    const link = await screen.findByRole('menuitem', { name: /go to my workspace/i });
    expect(link.getAttribute('href')).toBe('/');
    expect(screen.getByRole('menuitem', { name: /account settings/i })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /sign out/i })).toBeTruthy();
    cleanup();
    setUser('EMPLOYEE');
    renderPortal();
    fireEvent.click(await screen.findByRole('button', { name: /account: Ada Admin/i }));
    expect(await screen.findByRole('menuitem', { name: /account settings/i })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /go to my workspace/i })).toBeNull();
  });

  it('phone width: fixed bottom tab bar + More sheet, no top strip', async () => {
    const orig = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: q.includes('640'),
      media: q,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      setUser('EMPLOYEE');
      renderPortal();
      const nav = await screen.findByRole('navigation', { name: 'Primary' });
      expect(nav.className).toContain('op-tabbar');
      // Audit #4: the phone top-left is no longer empty — brand renders
      // alongside the tab bar (desktop nav strip stays unmounted).
      expect(screen.getByRole('link', { name: /ITMS Self Service portal home/i })).toBeTruthy();
      expect(screen.getAllByRole('navigation', { name: 'Primary' })).toHaveLength(1);
      for (const label of ['Home', 'My requests', 'My devices', 'My software']) {
        expect(within(nav).getByRole('link', { name: label })).toBeTruthy();
      }
      fireEvent.click(within(nav).getByRole('button', { name: /more/i }));
      const sheet = await screen.findByRole('dialog', { name: 'All pages' });
      expect(within(sheet).getByRole('link', { name: /Repairs and cover/ })).toBeTruthy();
      expect(within(sheet).getByRole('link', { name: /My team/ })).toBeTruthy();
      expect(within(sheet).getByRole('link', { name: /Can I use it/ })).toBeTruthy();
      // Portal users reach the (exempt) changelog from the More sheet.
      const changelogTile = within(sheet).getByRole('link', { name: /Changelog/ });
      expect(changelogTile.getAttribute('href')).toBe('/changelog');
      expect(changelogTile.className).toContain('op-sheet-tile');
      expect(within(sheet).getByRole('link', { name: /Repairs and cover/ }).className).toContain('op-sheet-tile');
      expect(sheet.querySelectorAll('.op-sheet-grid')).toHaveLength(1);
      expect(sheet.querySelectorAll('.op-sheet-row')).toHaveLength(0);
    } finally {
      window.matchMedia = orig;
    }
  });

  function mockPhoneWidth() {
    const orig = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: q.includes('640'),
      media: q,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    return orig;
  }

  it('phone width: sheet tiles tint the active route with aria-current', async () => {
    const orig = mockPhoneWidth();
    try {
      setUser('EMPLOYEE');
      renderPortal('/portal/warranty');
      const nav = await screen.findByRole('navigation', { name: 'Primary' });
      fireEvent.click(within(nav).getByRole('button', { name: /more/i }));
      const sheet = await screen.findByRole('dialog', { name: 'All pages' });
      const repairs = within(sheet).getByRole('link', { name: /Repairs and cover/ });
      expect(repairs.className).toContain('op-sheet-tile');
      expect(repairs.className).toContain('on');
      expect(repairs.getAttribute('aria-current')).toBe('page');
      const team = within(sheet).getByRole('link', { name: /My team/ });
      expect(team.className).not.toContain('on');
      expect(team.getAttribute('aria-current')).toBeNull();
    } finally {
      window.matchMedia = orig;
    }
  });

  it('phone width: dragging the sheet header past 30% dismisses it and refocuses More', async () => {
    const orig = mockPhoneWidth();
    try {
      setUser('EMPLOYEE');
      renderPortal();
      const nav = await screen.findByRole('navigation', { name: 'Primary' });
      const more = within(nav).getByRole('button', { name: /more/i });
      fireEvent.click(more);
      const sheet = await screen.findByRole('dialog', { name: 'All pages' });
      Object.defineProperty(sheet, 'offsetHeight', { value: 400, configurable: true });
      const zone = sheet.querySelector('.op-sheet-dragzone') as HTMLElement;
      // Explicit-timestamp events so the 60px move reads as a slow drag
      // (0.3px/ms, no flick) regardless of machine speed.
      const pointer = (type: string, clientY: number, timeStamp: number) => {
        const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
        Object.defineProperty(ev, 'pointerId', { value: 1 });
        Object.defineProperty(ev, 'timeStamp', { value: timeStamp });
        act(() => {
          zone.dispatchEvent(ev);
        });
      };
      pointer('pointerdown', 100, 1000);
      pointer('pointermove', 160, 1200);
      expect(sheet.style.transform).toContain('translateY(60px)');
      pointer('pointerup', 160, 1400);
      // 60px of 400px is below 30%: snaps back and stays open.
      expect(screen.getByRole('dialog', { name: 'All pages' })).toBeTruthy();
      expect(sheet.style.transform).toBe('');
      fireEvent.pointerDown(zone, { pointerId: 1, clientY: 100 });
      fireEvent.pointerMove(zone, { pointerId: 1, clientY: 300 });
      fireEvent.pointerUp(zone, { pointerId: 1, clientY: 300 });
      expect(screen.queryByRole('dialog', { name: 'All pages' })).toBeNull();
      expect(document.activeElement).toBe(more);
    } finally {
      window.matchMedia = orig;
    }
  });
});

describe('OpusPortalShell html canvas paint attribute', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-opus-shell');
  });

  it('sets data-opus-shell="portal" on <html> while mounted, removes it on unmount', async () => {
    setUser('EMPLOYEE');
    const { unmount } = renderPortal();
    await screen.findByText('portal home');
    expect(document.documentElement.getAttribute('data-opus-shell')).toBe('portal');
    unmount();
    expect(document.documentElement.getAttribute('data-opus-shell')).toBeNull();
  });

  it('restores the previous data-opus-shell value on unmount', async () => {
    document.documentElement.setAttribute('data-opus-shell', 'workspace');
    setUser('EMPLOYEE');
    const { unmount } = renderPortal();
    await screen.findByText('portal home');
    expect(document.documentElement.getAttribute('data-opus-shell')).toBe('portal');
    unmount();
    expect(document.documentElement.getAttribute('data-opus-shell')).toBe('workspace');
  });
});
