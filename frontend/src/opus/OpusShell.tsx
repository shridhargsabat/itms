import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, LogOut } from 'lucide-react';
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

  useEffect(() => {
    applyTheme();
    watchSystemTheme();
    window.scrollTo(0, 0);
  }, [location.pathname]);

  const updateNavFades = useCallback(() => {
    const nav = navRef.current;
    if (!nav) return;
    const next = navEdgeFades(nav.scrollLeft, nav.clientWidth, nav.scrollWidth);
    setNavFades((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
  }, []);

  // Edge-fade affordance: refresh on scroll, resize, and route changes
  // (route changes the active item, hence the scroll position below).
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
  }, [updateNavFades]);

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
  }, [location.pathname, staff, primaries.length, updateNavFades]);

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

        <nav
          className={`op-nav${navFades.left ? ' op-nav-fade-left' : ''}${navFades.right ? ' op-nav-fade-right' : ''}`}
          aria-label="Primary"
          ref={navRef}
        >
          {primaries.map((p) => {
            const current = p.end
              ? location.pathname === p.to
              : location.pathname === p.to || location.pathname.startsWith(`${p.to}/`);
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
    </div>
  );
}
