import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  BarChart3,
  ChevronDown,
  Ellipsis,
  House,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  LogOut,
  Monitor,
  ShieldCheck,
  Ticket,
  UserRoundCheck,
  X,
  type LucideIcon,
} from 'lucide-react';
import { clearSession, getCachedUser, getRoles, logout } from '@/api/client';
import { roleLabel, isStaffUser } from '@/lib/roleLabel';
import { visibleNavGroups, type NavChild } from '@/lib/nav';
import { applyTheme, watchSystemTheme } from '@/lib/theme';
import NotificationsBell from '@/components/NotificationsBell';
import ThemeToggle from '@/components/ThemeToggle';
import UpdateToast from '@/components/UpdateToast';

/**
 * Opus primary nav in prototype order (F1, #447): Today, Dashboard,
 * Tickets, Devices, Warranty, Licenses, People, Apps, Reports (Apps
 * joins between People and Reports with F6, #452). Every other visible
 * route stays reachable through the More menu, gated by the same
 * visibleNavGroups role tiers as the other shells. Dashboard
 * (/analytics, F2 #448), Apps (/apps, F6 #452) and Reports (/reports,
 * F8 #454) are not visibleNavGroups staff gates — Dashboard and Apps are
 * staff-tier data endpoints (insights/overview; apps list route_layer
 * require_staff), and the B3 report suite is staff-tier too
 * (reports.rs suite_router), so all three gate on isStaffUser instead of
 * the nav tree (`/reports` carries no `staff` flag in nav.ts — hiding it
 * here is Opus-only and leaves the other families untouched); `/apps`
 * itself is opus-only (OpusAppsGate redirects every other family to `/`).
 */
const PRIMARY: Array<{ to: string; label: string; end?: boolean }> = [
  { to: '/', label: 'Today', end: true },
  { to: '/analytics', label: 'Dashboard' },
  { to: '/tickets', label: 'Tickets' },
  { to: '/assets', label: 'Devices' },
  { to: '/warranty', label: 'Warranty' },
  { to: '/licenses', label: 'Licenses' },
  { to: '/onboarding', label: 'People' },
  { to: '/apps', label: 'Apps' },
  { to: '/reports', label: 'Reports' },
];

const PRIMARY_PATHS = new Set(PRIMARY.map((p) => p.to));

/**
 * Phone bottom tab bar (#485): at ≤640px the scrollable top strip is
 * replaced by a fixed bottom bar — Today / Tickets / Devices / Licenses
 * (the highest-traffic primaries, same `primaries` visibility filter as
 * the top nav, so a filtered-out tab is dropped, never dead) plus a More
 * tab whose bottom sheet lists every remaining visible route. ≥641px
 * keeps the top strip exactly as before.
 */
const TAB_PATHS = ['/', '/tickets', '/assets', '/licenses'];
const TAB_ICONS: Record<string, LucideIcon> = {
  '/': House,
  '/tickets': Ticket,
  '/assets': Monitor,
  '/licenses': KeyRound,
};
/** Sheet icons for primaries with no nav-tree child (/analytics, /apps). */
const PRIMARY_FALLBACK_ICONS: Record<string, LucideIcon> = {
  '/analytics': LayoutDashboard,
  '/apps': LayoutGrid,
  '/reports': BarChart3,
  '/warranty': ShieldCheck,
  '/onboarding': UserRoundCheck,
};

const PHONE_NAV_QUERY = '(max-width: 640px)';

/**
 * True at phone widths. The matchMedia gate mounts exactly ONE Primary
 * nav at a time (top strip OR tab bar), so the hidden one is never in
 * the accessibility tree or tab order; opus.css display-gates both
 * navs at the same breakpoint as a second layer.
 */
export function usePhoneNavWidth(): boolean {
  const [phone, setPhone] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia(PHONE_NAV_QUERY).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(PHONE_NAV_QUERY);
    setPhone(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setPhone(e.matches);
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
    else mq.addListener?.(onChange);
    return () => {
      if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', onChange);
      else mq.removeListener?.(onChange);
    };
  }, []);
  return phone;
}

// flipped to true by F12 (#458) when /portal routes land
export const OPUS_PORTAL_AVAILABLE = false;

/**
 * Which edges of the scrollable phone nav actually overflow and should
 * therefore fade (QA sweep P3): at rest only the right edge (more items
 * off-screen right); mid-scroll both; at the end only the left. A
 * non-overflowing nav (desktop) fades neither edge. Pure so the boundary
 * logic is unit-testable without layout.
 */
export function navEdgeFades(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
): { left: boolean; right: boolean } {
  if (!Number.isFinite(scrollLeft) || !Number.isFinite(clientWidth) || !Number.isFinite(scrollWidth)) {
    return { left: false, right: false };
  }
  if (scrollWidth <= clientWidth + 1) return { left: false, right: false };
  return {
    left: scrollLeft > 1,
    right: scrollLeft + clientWidth < scrollWidth - 1,
  };
}

/** Popover menu: Escape/outside-click close, focus returns to the trigger. */
function OpusMenu({
  label,
  trigger,
  children,
  onClose,
}: {
  label: string;
  trigger: (props: {
    onClick: () => void;
    'aria-expanded': boolean;
    'aria-haspopup': 'menu';
  }) => ReactNode;
  children: (close: () => void) => ReactNode;
  onClose?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);

  const close = () => {
    setOpen(false);
    onClose?.();
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close();
        triggerRef.current?.querySelector<HTMLElement>('button')?.focus();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) close();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
    // close is stable enough for this mount-once-per-open wiring
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <div className="op-menu-wrap" ref={wrapRef}>
      <div ref={triggerRef}>
        {trigger({
          onClick: () => setOpen((v) => !v),
          'aria-expanded': open,
          'aria-haspopup': 'menu',
        })}
      </div>
      {open && (
        <div className="op-menu" role="menu" aria-label={label}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

export default function OpusShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const navRef = useRef<HTMLElement>(null);
  const [navFades, setNavFades] = useState({ left: false, right: false });
  const user = getCachedUser();
  const roles = useQuery({ queryKey: ['roles'], queryFn: getRoles, staleTime: 30_000 });
  const groups = visibleNavGroups(user, roles.data);
  const visibleByPath = new Map<string, NavChild>();
  for (const g of groups) for (const c of g.children) visibleByPath.set(c.to, c);
  const staff = isStaffUser(user, roles.data);
  const primaries = PRIMARY.filter((p) =>
    p.to === '/analytics' || p.to === '/apps' || p.to === '/reports' ? staff : visibleByPath.has(p.to),
  );
  const rest: NavChild[] = [];
  for (const g of groups) for (const c of g.children) if (!PRIMARY_PATHS.has(c.to)) rest.push(c);
  const initials = (user?.name ?? user?.email ?? '?').slice(0, 2).toUpperCase();

  // Phone bottom tab bar (#485): tabs are the visible primaries at the
  // TAB_PATHS routes (same filter as `primaries` — dropped, never dead);
  // the sheet lists the remaining primaries plus the grouped rest routes
  // (visibleNavGroups minus primaries, so staff-gated Dashboard/Apps/
  // Reports stay absent for non-staff everywhere).
  const phone = usePhoneNavWidth();
  const [moreOpen, setMoreOpen] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const tabPrimaries = TAB_PATHS.map((to) => primaries.find((p) => p.to === to)).filter(
    (p): p is (typeof primaries)[number] => Boolean(p),
  );
  const sheetPrimaries = primaries.filter((p) => !TAB_PATHS.includes(p.to));
  const sheetRestGroups = groups
    .map((g) => ({ ...g, children: g.children.filter((c) => !PRIMARY_PATHS.has(c.to)) }))
    .filter((g) => g.children.length > 0);
  const hasSheet = sheetPrimaries.length > 0 || sheetRestGroups.length > 0;

  const pathMatches = (to: string, end?: boolean) =>
    end ? location.pathname === to : location.pathname === to || location.pathname.startsWith(`${to}/`);
  const onSheetRoute =
    sheetPrimaries.some((p) => pathMatches(p.to, p.end)) ||
    sheetRestGroups.some((g) => g.children.some((c) => pathMatches(c.to, c.end)));

  // Sheet dismissal (shared BottomNav pattern): Escape/scrim return focus
  // to the More trigger; link clicks navigate and let the pathname effect
  // close the sheet without stealing focus back.
  const closeMore = useCallback(() => {
    setMoreOpen(false);
    moreBtnRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!phone) setMoreOpen(false);
  }, [phone]);

  useEffect(() => {
    if (!moreOpen) return;
    const sheet = sheetRef.current;
    if (!sheet) return;
    const FOCUSABLE =
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const focusables = () => Array.from(sheet.querySelectorAll<HTMLElement>(FOCUSABLE));
    (focusables()[0] ?? sheet).focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMore();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !sheet.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !sheet.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [moreOpen, closeMore]);

  useEffect(() => {
    applyTheme();
    watchSystemTheme();
    window.scrollTo(0, 0);
    setMoreOpen(false);
  }, [location.pathname]);

  const updateNavFades = useCallback(() => {
    const nav = navRef.current;
    if (!nav) return;
    const next = navEdgeFades(nav.scrollLeft, nav.clientWidth, nav.scrollWidth);
    setNavFades((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
  }, []);

  // Edge-fade affordance: refresh on scroll, resize, and route changes
  // (route changes the active item, hence the scroll position below).
  // `phone` in the deps: a phone<->desktop crossing remounts .op-nav
  // (navRef now points at the new element), so listeners must re-attach.
  useEffect(() => {
    const nav = navRef.current;
    updateNavFades();
    if (!nav) return;
    nav.addEventListener('scroll', updateNavFades, { passive: true });
    window.addEventListener('resize', updateNavFades);
    return () => {
      nav.removeEventListener('scroll', updateNavFades);
      window.removeEventListener('resize', updateNavFades);
    };
  }, [updateNavFades, phone]);

  // Keep the active primary fully in view in the scrollable top nav:
  // on narrow viewports later primaries sit past the visible strip.
  // Center it (snap proximity then rests on whole items); a non-overflowing
  // nav (desktop) is left untouched. scrollIntoView is absent/no-op in
  // jsdom, so guard it and fall back to the container scroll math.
  useEffect(() => {
    const nav = navRef.current;
    const link = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !link || nav.scrollWidth <= nav.clientWidth + 1) {
      updateNavFades();
      return;
    }
    if (typeof link.scrollIntoView === 'function') {
      try {
        link.scrollIntoView({ inline: 'center', block: 'nearest' });
      } catch {
        const nr = nav.getBoundingClientRect();
        const lr = link.getBoundingClientRect();
        nav.scrollTo?.({ left: Math.max(0, nav.scrollLeft + (lr.left - nr.left) - 8) });
      }
    } else {
      const nr = nav.getBoundingClientRect();
      const lr = link.getBoundingClientRect();
      if (lr.left < nr.left || lr.right > nr.right) {
        nav.scrollTo?.({ left: Math.max(0, nav.scrollLeft + (lr.left - nr.left) - 8) });
      }
    }
    // The centering above moves scrollLeft; the scroll listener normally
    // refreshes the fades, but refresh directly too in case it did not move.
    updateNavFades();
  }, [location.pathname, staff, primaries.length, updateNavFades, phone]);

  const signOut = async () => {
    await logout().catch(() => {});
    await clearSession();
    navigate('/login', { replace: true });
  };

  return (
    <div className="op-root">
      <UpdateToast />
      <header className="op-topbar">
        <NavLink to="/" className="op-brand" aria-label="ITMS home">
          <span className="op-logo" aria-hidden="true">
            IT
          </span>
          <span className="op-brand-name">ITMS</span>
        </NavLink>

        {/* Desktop/tablet primary strip — unmounted at ≤640px (tab bar
            below takes over), so only one Primary nav exists at a time. */}
        {!phone && (
        <nav
          className={`op-nav${navFades.left ? ' op-nav-fade-left' : ''}${navFades.right ? ' op-nav-fade-right' : ''}`}
          aria-label="Primary"
          ref={navRef}
        >
          {primaries.map((p) => {
            const current = pathMatches(p.to, p.end);
            return (
              <NavLink
                key={p.to}
                to={p.to}
                end={p.end}
                className={({ isActive }) => (isActive ? 'op-navlink on' : 'op-navlink')}
                aria-current={current ? 'page' : undefined}
              >
                {p.label}
              </NavLink>
            );
          })}
          {rest.length > 0 && (
            <OpusMenu
              label="More"
              trigger={(props) => (
                <button type="button" className="op-navlink" style={{ border: 0, background: 'transparent', cursor: 'pointer', font: 'inherit' }} {...props}>
                  More
                  <ChevronDown className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            >
              {(close) => (
                <>
                  {rest.map((c) => (
                    <NavLink key={c.to} to={c.to} className="op-menu-row" role="menuitem" onClick={close}>
                      <c.icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                      <span>{c.label}</span>
                    </NavLink>
                  ))}
                </>
              )}
            </OpusMenu>
          )}
        </nav>
        )}

        <div className="op-bar-end">
          <NotificationsBell />
          <OpusMenu
            label="Account"
            trigger={(props) => (
              <button type="button" className="op-account" aria-label={`Account: ${user?.name ?? user?.email ?? 'account'}`} {...props}>
                <span className="op-face" aria-hidden="true">
                  {initials}
                </span>
                <span className="op-account-name" style={{ fontWeight: 600, fontSize: 14 }}>
                  {user?.name ?? user?.email ?? 'Account'}
                </span>
              </button>
            )}
          >
            {(close) => (
              <>
                <div>
                  <b>{user?.name ?? user?.email ?? 'Account'}</b>
                  <small>{user?.email}</small>
                  <small>
                    {roleLabel(user?.role, roles.data)} · build {__BUILD_SHA__}
                  </small>
                </div>
                {staff && OPUS_PORTAL_AVAILABLE && (
                  <NavLink to="/portal" className="op-btn primary" role="menuitem" onClick={close}>
                    Go to my portal
                  </NavLink>
                )}
                <NavLink to="/account" className="op-menu-row" role="menuitem" onClick={close}>
                  Account settings
                </NavLink>
                <div className="op-menu-row" role="menuitem">
                  <ThemeToggle showLabel variant="ghost" direction="up" />
                  <span>Theme</span>
                </div>
                <button
                  type="button"
                  className="op-menu-row"
                  role="menuitem"
                  onClick={() => void signOut()}
                >
                  <LogOut className="h-5 w-5 shrink-0" aria-hidden="true" />
                  Sign out
                </button>
              </>
            )}
          </OpusMenu>
        </div>
      </header>

      <main className={location.pathname === '/' ? 'op-main flush' : 'op-main'}>
        <div key={location.pathname}>
          <Outlet />
        </div>
      </main>

      {/* Phone bottom tab bar (#485) + More bottom sheet — rendered only
          at ≤640px; the top strip above is unmounted then. */}
      {phone && (
        <>
          {moreOpen && hasSheet && (
            <>
              <div className="op-sheet-scrim" onClick={closeMore} aria-hidden="true" />
              <div
                ref={sheetRef}
                role="dialog"
                aria-modal="true"
                aria-label="All pages"
                tabIndex={-1}
                className="op-sheet"
              >
                <span className="op-sheet-handle" aria-hidden="true" />
                <div className="op-sheet-head">
                  <h2 className="op-sheet-title">All pages</h2>
                  <button
                    type="button"
                    className="op-iconbtn"
                    onClick={closeMore}
                    aria-label="Close all pages"
                  >
                    <X className="h-5 w-5" aria-hidden="true" />
                  </button>
                </div>
                {sheetPrimaries.length > 0 && (
                  <>
                    <h3 className="op-sheet-group">Pages</h3>
                    {sheetPrimaries.map((p) => {
                      const Icon = visibleByPath.get(p.to)?.icon ?? PRIMARY_FALLBACK_ICONS[p.to] ?? House;
                      return (
                        <NavLink
                          key={p.to}
                          to={p.to}
                          end={p.end}
                          className="op-sheet-row"
                          onClick={() => setMoreOpen(false)}
                        >
                          <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                          <span>{p.label}</span>
                        </NavLink>
                      );
                    })}
                  </>
                )}
                {sheetRestGroups.map((g) => (
                  <div key={g.id}>
                    <h3 className="op-sheet-group">{g.label}</h3>
                    {g.children.map((c) => (
                      <NavLink
                        key={c.to}
                        to={c.to}
                        end={c.end}
                        className="op-sheet-row"
                        onClick={() => setMoreOpen(false)}
                      >
                        <c.icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                        <span>{c.label}</span>
                      </NavLink>
                    ))}
                  </div>
                ))}
              </div>
            </>
          )}

          <nav className="op-tabbar" aria-label="Primary">
            {tabPrimaries.map((p) => {
              const Icon = TAB_ICONS[p.to] ?? House;
              const current = pathMatches(p.to, p.end);
              return (
                <NavLink
                  key={p.to}
                  to={p.to}
                  end={p.end}
                  className={({ isActive }) => (isActive ? 'op-tab on' : 'op-tab')}
                  aria-current={current ? 'page' : undefined}
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                  <span>{p.label}</span>
                </NavLink>
              );
            })}
            {hasSheet && (
              <button
                ref={moreBtnRef}
                type="button"
                className={moreOpen || onSheetRoute ? 'op-tab on' : 'op-tab'}
                aria-expanded={moreOpen}
                aria-haspopup="dialog"
                onClick={() => setMoreOpen((v) => !v)}
              >
                <Ellipsis className="h-5 w-5" aria-hidden="true" />
                <span>More</span>
              </button>
            )}
          </nav>
        </>
      )}
    </div>
  );
}
