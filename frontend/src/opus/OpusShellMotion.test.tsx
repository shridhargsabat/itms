import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, type ComponentType } from 'react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusShell from './OpusShell';
import { OpusPortalGate } from './OpusPortalShell';
import { flushGhosts, setMotionMode } from '@/motion/testing';
import { PATH_ROUTE_KEYS, preloadViewChunkForPath } from '@/views/familyRegistry';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  setMotionMode('off');
  flushGhosts();
  sessionStorage.clear();
  localStorage.clear();
  window.matchMedia = origMatchMedia;
});

const { mockRoles, mockMe, mockFamily, mockMetrics } = vi.hoisted(() => ({
  mockRoles: vi.fn(),
  mockMe: vi.fn(),
  mockFamily: vi.fn(),
  mockMetrics: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getRoles: (...a: unknown[]) => mockRoles(...a),
    getDashboardMetrics: (...a: unknown[]) => mockMetrics(...a),
    me: (...a: unknown[]) => mockMe(...a),
  };
});
vi.mock('@/views/familyRegistry', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/views/familyRegistry')>();
  return { ...mod, useThemeFamily: () => mockFamily() };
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

window.HTMLElement.prototype.scrollIntoView = vi.fn();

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

const origMatchMedia = window.matchMedia;

/** Phone-width matchMedia stub (640 query matches; reduced-motion never). */
function mockPhoneWidth(phone = true) {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('640') ? phone : false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function renderShell(
  extraRoutes: Array<{ path: string; element: React.ReactNode }> = [],
  initialPath = '/',
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route element={<OpusShell />}>
            <Route path="/" element={<div>today page</div>} />
            <Route path="/analytics" element={<div>analytics page</div>} />
            <Route path="/tickets" element={<div>tickets page</div>} />
            <Route path="/assets" element={<div>devices page</div>} />
            {extraRoutes.map((r) => (
              <Route key={r.path} path={r.path} element={r.element} />
            ))}
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function BackButton() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(-1)}>
      go back
    </button>
  );
}

function renderPortal(path = '/portal') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<OpusPortalGate />}>
            <Route path="/portal" element={<div>portal home</div>} />
            <Route path="/portal/tickets" element={<div>portal tickets page</div>} />
            <Route path="/portal/assets" element={<div>portal devices page</div>} />
            <Route path="/portal/licenses" element={<div>portal software page</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockRoles.mockResolvedValue(ROLES);
  mockMe.mockRejectedValue(new TypeError('Failed to fetch'));
  // D6 nav count query: resolve 0 (pill hidden) so motion tests never fetch.
  mockMetrics.mockResolvedValue({ open_tickets: 0 });
  mockFamily.mockReturnValue('opus');
  localStorage.clear();
  sessionStorage.clear();
});

describe('C1 PageTransition + keyed Suspense (M5)', () => {
  it('workspace: shell + active tab respond while a first-visit chunk is still loading', async () => {
    setUser('ADMIN');
    let resolveChunk: (m: { default: ComponentType }) => void = () => {};
    const chunk = new Promise<{ default: ComponentType }>((res) => {
      resolveChunk = res;
    });
    const SlowTickets = lazy(() => chunk);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route element={<OpusShell />}>
              <Route path="/" element={<div>today page</div>} />
              <Route path="/tickets" element={<SlowTickets />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const ticketsLink = await screen.findByRole('link', { name: 'Tickets' });
    fireEvent.click(ticketsLink);
    // Active tab flips without waiting for the chunk…
    await waitFor(() => expect(ticketsLink.getAttribute('aria-current')).toBe('page'));
    // …the shell never unmounted…
    expect(screen.getByRole('link', { name: 'Today' })).toBeTruthy();
    // …and the outlet shows the skeleton fallback (not the old page).
    await waitFor(() => expect(screen.getByRole('status', { name: 'Loading page' })).toBeTruthy());
    expect(screen.queryByText('today page')).toBeNull();
    const wrapper = document.querySelector('[data-mo-page]') as HTMLElement;
    expect(wrapper).toBeTruthy();
    expect(wrapper.className).toContain('mo-page');
    expect(wrapper.style.transform).toBe('');
    await act(async () => {
      resolveChunk({ default: () => <div>slow tickets page</div> });
    });
    expect(await screen.findByText('slow tickets page')).toBeTruthy();
  });

  it('portal: outlet is wrapped in the opacity-only PageTransition with skeleton fallback', async () => {
    setUser('EMPLOYEE');
    renderPortal('/portal/tickets');
    expect(await screen.findByText('portal tickets page')).toBeTruthy();
    const wrapper = document.querySelector('[data-mo-page]') as HTMLElement;
    expect(wrapper).toBeTruthy();
    expect(wrapper.className).toContain('mo-page');
    expect(wrapper.style.transform).toBe('');
    expect(wrapper.closest('main')).toBeTruthy();
  });
});

describe('C1 scroll memory', () => {
  it('fresh navigation scrolls to top', async () => {
    setUser('ADMIN');
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    renderShell();
    await screen.findByText('today page');
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('back navigation restores the saved position (height already sufficient)', async () => {
    setUser('ADMIN');
    sessionStorage.setItem('mo-scroll:/tickets', '480');
    let height = 2000;
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      get: () => height,
    });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/tickets']}>
            <Routes>
              <Route element={<OpusShell />}>
                <Route path="/tickets" element={<div>tickets page</div>} />
              </Route>
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await screen.findByText('tickets page');
      await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 480));
    } finally {
      height = 0;
      Reflect.deleteProperty(document.documentElement, 'scrollHeight');
      Reflect.deleteProperty(window, 'innerHeight');
    }
  });

  it('restore retries until the document is tall enough (async content)', async () => {
    setUser('ADMIN');
    sessionStorage.setItem('mo-scroll:/tickets', '480');
    let height = 100;
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      get: () => height,
    });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/tickets']}>
            <Routes>
              <Route element={<OpusShell />}>
                <Route path="/tickets" element={<div>tickets page</div>} />
              </Route>
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await screen.findByText('tickets page');
      // Content grows after the primitive's single first-frame attempt.
      setTimeout(() => {
        height = 2000;
      }, 60);
      await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 480), { timeout: 3000 });
    } finally {
      Reflect.deleteProperty(document.documentElement, 'scrollHeight');
      Reflect.deleteProperty(window, 'innerHeight');
    }
  });

  it('clicking into a previously visited route (PUSH) goes to top, never restores', async () => {
    setUser('ADMIN');
    sessionStorage.setItem('mo-scroll:/tickets', '480');
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      get: () => 2000,
    });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    try {
      renderShell();
      const ticketsLink = await screen.findByRole('link', { name: 'Tickets' });
      await screen.findByText('today page');
      scrollTo.mockClear();
      fireEvent.click(ticketsLink);
      expect(await screen.findByText('tickets page')).toBeTruthy();
      await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 0));
      // Give any (incorrect) restore rAF a chance to fire, then assert absent.
      await act(async () => {
        await new Promise((r) => setTimeout(r, 80));
      });
      expect(scrollTo).not.toHaveBeenCalledWith(0, 480);
    } finally {
      Reflect.deleteProperty(document.documentElement, 'scrollHeight');
      Reflect.deleteProperty(window, 'innerHeight');
    }
  });

  it('actual browser Back (POP) restores the saved position', async () => {
    setUser('ADMIN');
    sessionStorage.setItem('mo-scroll:/tickets', '480');
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      get: () => 2000,
    });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    let y = 480;
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => y });
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation((_x, yy) => {
      y = yy as number;
    });
    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/tickets']}>
            <Routes>
              <Route element={<OpusShell />}>
                <Route path="/tickets" element={<div>tickets page</div>} />
                <Route
                  path="/"
                  element={
                    <BackButton />
                  }
                />
              </Route>
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await screen.findByText('tickets page');
      await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 480));
      // PUSH to Today: top again, and the 480 Tickets offset is re-saved.
      fireEvent.click(await screen.findByRole('link', { name: 'Today' }));
      await screen.findByRole('button', { name: 'go back' });
      await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 0));
      expect(sessionStorage.getItem('mo-scroll:/tickets')).toBe('480');
      scrollTo.mockClear();
      // POP back to Tickets: the saved 480 must come back.
      fireEvent.click(screen.getByRole('button', { name: 'go back' }));
      await screen.findByText('tickets page');
      await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 480));
    } finally {
      Reflect.deleteProperty(document.documentElement, 'scrollHeight');
      Reflect.deleteProperty(window, 'innerHeight');
      Reflect.deleteProperty(window, 'scrollY');
    }
  });
});

describe('C1 sliding indicators', () => {
  const descriptors: Record<string, PropertyDescriptor | undefined> = {};
  beforeEach(() => {
    for (const key of ['offsetWidth', 'offsetHeight', 'offsetLeft'] as const) {
      descriptors[key] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key);
    }
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset?.moKey ? 88 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset?.moKey ? 40 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetLeft', {
      configurable: true,
      get(this: HTMLElement) {
        if (!this.dataset?.moKey || !this.parentElement) return 0;
        const idx = [...this.parentElement.children].indexOf(this);
        return idx < 1 ? 0 : (idx - 1) * 88;
      },
    });
  });
  afterEach(() => {
    for (const key of ['offsetWidth', 'offsetHeight', 'offsetLeft'] as const) {
      const d = descriptors[key];
      if (d) Object.defineProperty(HTMLElement.prototype, key, d);
      else Reflect.deleteProperty(HTMLElement.prototype, key);
    }
    vi.restoreAllMocks();
  });

  it('workspace top nav: pill measures the active link and glides on navigation (full mode)', async () => {
    setMotionMode('full');
    setUser('ADMIN');
    const { container } = renderShell();
    const nav = (await screen.findByRole('link', { name: 'Today' })).closest('nav') as HTMLElement;
    const pill = nav.querySelector('[data-mo-indicator]') as HTMLElement;
    expect(pill).toBeTruthy();
    expect(nav.className).toContain('mo-ind-on');
    await waitFor(() => expect(pill.style.width).toBe('88px'));
    expect(pill.style.transform).toContain('translate(0px');
    expect(nav.querySelector('[data-mo-key="/"]')).toBeTruthy();
    expect(container.querySelector('[data-mo-key="/analytics"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Dashboard' }));
    await waitFor(() => expect(pill.style.transform).toContain('translate(88px'));
  });

  it('workspace: reduced mode keeps the .on fallback (no mo-ind-on)', async () => {
    setMotionMode('reduced');
    setUser('ADMIN');
    renderShell();
    const nav = (await screen.findByRole('link', { name: 'Today' })).closest('nav') as HTMLElement;
    expect(nav.className).not.toContain('mo-ind-on');
    expect(nav.querySelector('[data-mo-indicator]')).toBeTruthy();
  });

  it('pill remeasures when nav children insert before the active item (delayed roles)', async () => {
    setMotionMode('full');
    // Custom staff role: its tier is only known once /roles resolves, so
    // Dashboard is absent (and Tickets sits one slot left) until then.
    setUser('OPS_LEAD');
    let resolveRoles: (r: typeof ROLES) => void = () => {};
    const rolesPromise = new Promise<typeof ROLES>((res) => {
      resolveRoles = res;
    });
    mockRoles.mockImplementationOnce(() => rolesPromise);
    renderShell([], '/tickets');
    const nav = (await screen.findByRole('link', { name: 'Tickets' })).closest('nav') as HTMLElement;
    const pill = nav.querySelector('[data-mo-indicator]') as HTMLElement;
    expect(pill).toBeTruthy();
    // Before roles resolve there is no Dashboard item: Tickets is the 2nd
    // child after the pill, so the pill sits at translate(88px).
    await waitFor(() => expect(pill.style.transform).toContain('translate(88px'));
    // Staff roles resolve and Dashboard inserts before Tickets; the active
    // key never changed, but the pill must glide one item right.
    await act(async () => {
      resolveRoles([
        ...ROLES,
        { code: 'OPS_LEAD', name: 'Ops Lead', description: '', tier: 'staff', is_system: false, active: true, user_count: 1 },
      ]);
    });
    expect(await screen.findByRole('link', { name: 'Dashboard' })).toBeTruthy();
    await waitFor(() => expect(pill.style.transform).toContain('translate(176px'));
  });

  it('portal top nav: pill + data-mo-key in full mode; no mo-ind-on when reduced', async () => {
    setMotionMode('full');
    setUser('EMPLOYEE');
    renderPortal('/portal/tickets');
    const home = await screen.findByRole('link', { name: 'My requests' });
    const nav = home.closest('nav') as HTMLElement;
    expect(nav.className).toContain('mo-ind-on');
    const pill = nav.querySelector('[data-mo-indicator]') as HTMLElement;
    expect(pill).toBeTruthy();
    await waitFor(() => expect(pill.style.width).toBe('88px'));
    expect(pill.style.transform).toContain('translate(88px');

    cleanup();
    setMotionMode('reduced');
    renderPortal('/portal/tickets');
    const nav2 = (await screen.findByRole('link', { name: 'My requests' })).closest('nav') as HTMLElement;
    expect(nav2.className).not.toContain('mo-ind-on');
  });

  it('phone tab bar carries the pill and the More tab is keyed', async () => {
    setMotionMode('full');
    mockPhoneWidth(true);
    setUser('ADMIN');
    renderShell();
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    expect(nav.className).toContain('op-tabbar');
    expect(nav.className).toContain('mo-ind-on');
    expect(nav.querySelector('[data-mo-indicator]')).toBeTruthy();
    expect(nav.querySelector('[data-mo-key="/tickets"]')).toBeTruthy();
    expect(nav.querySelector('[data-mo-key="more"]')).toBeTruthy();
  });
});

describe('C1 More sheet enter/exit (phone)', () => {
  beforeEach(() => {
    mockPhoneWidth(true);
  });

  it('sheet gets mo-sheet/mo-scrim, tiles stagger in full mode', async () => {
    setMotionMode('full');
    setUser('ADMIN');
    const { container } = renderShell();
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    fireEvent.click(within(nav).getByRole('button', { name: /more/i }));
    const sheet = await screen.findByRole('dialog', { name: 'All pages' });
    expect(sheet.className).toContain('mo-sheet');
    expect(container.querySelector('.op-sheet-scrim')?.className).toContain('mo-scrim');
    const grid = sheet.querySelector('[data-mo-stagger]') as HTMLElement;
    expect(grid).toBeTruthy();
    expect(grid.className).toContain('op-sheet-grid');
    const tile = grid.querySelector('[data-mo-item]') as HTMLElement;
    expect(tile).toBeTruthy();
    expect(tile.className).toContain('mo-stagger-item');
    expect(tile.style.getPropertyValue('--mo-i')).toBeTruthy();
  });

  it('Escape close ghosts the sheet inert (no role/dialog left in a11y tree) and timeout removes it', async () => {
    setMotionMode('full');
    setUser('ADMIN');
    renderShell();
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    const more = within(nav).getByRole('button', { name: /more/i });
    fireEvent.click(more);
    const sheet = await screen.findByRole('dialog', { name: 'All pages' });
    expect(sheet).toBeTruthy();
    // Fake timers only from here: findBy polling needs real timers, and
    // the ghost removal guarantee is a plain setTimeout.
    vi.useFakeTimers();
    fireEvent.keyDown(document, { key: 'Escape' });
    await act(async () => {});
    expect(screen.queryByRole('dialog', { name: 'All pages' })).toBeNull();
    const ghost = document.querySelector('.mo-ghost-sheet') as HTMLElement;
    expect(ghost).toBeTruthy();
    expect(ghost.getAttribute('aria-hidden')).toBe('true');
    expect(ghost.hasAttribute('inert')).toBe(true);
    expect(ghost.style.pointerEvents).toBe('none');
    expect(ghost.querySelector('[role]')).toBeNull();
    expect(document.activeElement).toBe(more);
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(document.querySelector('.mo-ghost-sheet')).toBeNull();
    vi.useRealTimers();
  });

  it('drag-dismiss continues downward from the finger position (M7 keyframes)', async () => {
    setMotionMode('full');
    setUser('ADMIN');
    const animateCalls: Array<Array<Record<string, string>>> = [];
    const origAnimate = HTMLElement.prototype.animate;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (HTMLElement.prototype as any).animate = function (keyframes: Array<Record<string, string>>) {
      animateCalls.push(keyframes);
      return { onfinish: null };
    };
    try {
      renderShell();
      const nav = await screen.findByRole('navigation', { name: 'Primary' });
      fireEvent.click(within(nav).getByRole('button', { name: /more/i }));
      const sheet = await screen.findByRole('dialog', { name: 'All pages' });
      Object.defineProperty(sheet, 'offsetHeight', { value: 400, configurable: true });
      const zone = sheet.querySelector('.op-sheet-dragzone') as HTMLElement;
      fireEvent.pointerDown(zone, { pointerId: 1, clientY: 100 });
      fireEvent.pointerMove(zone, { pointerId: 1, clientY: 300 });
      expect(sheet.style.transform).toContain('translateY(200px)');
      fireEvent.pointerUp(zone, { pointerId: 1, clientY: 300 });
      expect(screen.queryByRole('dialog', { name: 'All pages' })).toBeNull();
      await act(async () => {});
      const ghost = document.querySelector('.mo-ghost-sheet') as HTMLElement;
      expect(ghost).toBeTruthy();
      expect(ghost.style.transform).toContain('translateY(200px)');
      const sheetFrames = animateCalls.find((f) => f[0]?.transform?.includes('200px'));
      expect(sheetFrames).toBeTruthy();
      expect(sheetFrames![sheetFrames!.length - 1].transform).toContain('translateY(224px)');
    } finally {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (HTMLElement.prototype as any).animate = origAnimate;
    }
  });

  it('portal sheet ghosts too (parity)', async () => {
    setMotionMode('full');
    setUser('EMPLOYEE');
    renderPortal('/portal');
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    fireEvent.click(within(nav).getByRole('button', { name: /more/i }));
    const sheet = await screen.findByRole('dialog', { name: 'All pages' });
    expect(sheet.className).toContain('mo-sheet');
    fireEvent.keyDown(document, { key: 'Escape' });
    await act(async () => {});
    expect(screen.queryByRole('dialog', { name: 'All pages' })).toBeNull();
    expect(document.querySelector('.mo-ghost-sheet')).toBeTruthy();
  });
});

describe('C1 chunk preload registry', () => {
  it('PATH_ROUTE_KEYS covers every workspace route in main.tsx', () => {
    expect(Object.keys(PATH_ROUTE_KEYS).sort()).toEqual(
      [
        '/', '/analytics', '/assets', '/warranty', '/onboarding', '/notifications',
        '/requests', '/licenses', '/tickets', '/cmdb', '/audit', '/masters',
        '/settings', '/offline', '/account', '/kb', '/reports', '/scan',
        '/labels', '/changelog',
      ].sort(),
    );
  });

  it('preload is a no-throw best-effort for unknown paths', () => {
    expect(() => preloadViewChunkForPath('/definitely-not-a-route', 'opus')).not.toThrow();
  });
});

describe('shell-motion.css pins', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(resolve(here, '../motion/shell-motion.css'), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

  it('binds press feedback to nav/tab/icon/bell/tiles via tokens (no raw ms, no keyframes)', () => {
    expect(css).toContain('.op-navlink:active');
    expect(css).toContain('.op-tab:active');
    expect(css).toContain('.op-iconbtn:active');
    expect(css).toContain('transform: scale(var(--mo-press))');
    expect(css).not.toContain('@keyframes');
    expect(css).not.toMatch(/:\s*\d+ms/);
  });

  it('never clips the tab bar (the #468/#554 safe-area paint stays untouched)', () => {
    expect(css).not.toMatch(/\.op-tabbar[^{]*\{[^}]*overflow\s*:\s*hidden/);
  });

  it('indicator pills paint under the links and only suppress .on in full mode', () => {
    expect(css).toContain('.op-nav-indicator');
    expect(css).toContain('.op-tabbar-indicator');
    expect(css).toContain('.mo-ind-on .op-navlink.on');
    expect(css).toContain('background: transparent');
  });

  it('links stay above the pill in EVERY mode (reduced pill can never cover a label)', () => {
    // Unconditional stacking rule (not gated on .mo-ind-on / full mode):
    // even if the pill paints, the active link's text/icon stays on top.
    const stacking = css.match(/\.op-nav\s+\.op-navlink\s*,\s*\[data-family="opus"\]\s+\.op-tabbar\s+\.op-tab\s*\{[^}]*\}/);
    expect(stacking).toBeTruthy();
    expect(stacking![0]).toContain('position: relative');
    expect(stacking![0]).toContain('z-index: 1');
  });

  it('motion.css hides the indicator unless full mode', () => {
    const motionCss = readFileSync(resolve(here, '../motion/motion.css'), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
    expect(motionCss).toContain('html:not([data-motion="full"]) .mo-indicator');
    expect(motionCss).toMatch(/html:not\(\[data-motion="full"\]\) \.mo-indicator\s*\{[^}]*display:\s*none/);
  });

  it('route wrapper stays transform-free (.mo-page is opacity-only in motion.css)', () => {
    expect(css).not.toMatch(/\.mo-page[^{]*\{[^}]*(transform|filter|will-change)/);
  });
});
