import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import {
  Ellipsis,
  History,
  House,
  KeyRound,
  LayoutGrid,
  Monitor,
  ShieldCheck,
  Ticket,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { applyTheme, watchSystemTheme } from '@/lib/theme';
import NotificationsBell from '@/components/NotificationsBell';
import UpdateToast from '@/components/UpdateToast';
import { PageTransition, Stagger, useMotionMode, useSlidingIndicator } from '@/motion';
import { preloadViewChunkForPath, useThemeFamily } from '@/views/familyRegistry';
import {
  OpusRouteSkeleton,
  ScrimExitGhost,
  SheetExitGhost,
  navEdgeFades,
  useOpusShellChrome,
  usePhoneNavWidth,
  useSheetDrag,
  useShellScrollRestore,
} from './OpusShell';
import { OpusAccountMenu } from './ui';

/**
 * Portal chunk loaders (mirrors the lazy imports in main.tsx): shells
 * call these on pointer-down so a first-visit portal route does not
 * suspend. Same module paths — Vite caches the import either way.
 */
const PORTAL_LOADERS: Record<string, () => Promise<unknown>> = {
  '/portal': () => import('@/opus/OpusPortalHome'),
  '/portal/tickets': () => import('@/opus/OpusPortalRequests'),
  '/portal/assets': () => import('@/opus/OpusPortalDevices'),
  '/portal/warranty': () => import('@/opus/OpusPortalCover'),
  '/portal/licenses': () => import('@/opus/OpusPortalSoftware'),
  '/portal/team': () => import('@/opus/OpusPortalTeam'),
  '/portal/apps': () => import('@/opus/OpusPortalApps'),
};

export function preloadPortalChunk(path: string): void {
  void PORTAL_LOADERS[path]?.().catch(() => {});
}

/**
 * Opus employee portal (F12, #458) — portal-local route table. These routes
 * deliberately do NOT join RouteKey/GLASS_VIEWS/FAMILY_VIEWS (pinned in the
 * F12 brief §1.2): they are opus-only, registered as a sibling route group
 * in main.tsx behind OpusPortalGate.
 */
export const PORTAL_ROUTES: Array<{ key: string; path: string; label: string; icon: LucideIcon }> = [
  { key: 'PORTAL_HOME', path: '/portal', label: 'Home', icon: House },
  { key: 'PORTAL_TICKETS', path: '/portal/tickets', label: 'My requests', icon: Ticket },
  { key: 'PORTAL_ASSETS', path: '/portal/assets', label: 'My devices', icon: Monitor },
  { key: 'PORTAL_WARRANTY', path: '/portal/warranty', label: 'Repairs and cover', icon: ShieldCheck },
  { key: 'PORTAL_LICENSES', path: '/portal/licenses', label: 'My software', icon: KeyRound },
  { key: 'PORTAL_TEAM', path: '/portal/team', label: 'My team', icon: Users },
  { key: 'PORTAL_APPS', path: '/portal/apps', label: 'Can I use it?', icon: LayoutGrid },
];

/** Changelog entry for the portal More sheet. Deliberately NOT part of
 * PORTAL_ROUTES (pinned route table + desktop nav stay portal-only):
 * /changelog is an exempt workspace page (see PORTAL_EXEMPT), surfaced
 * as a sheet-only tile so portal users can reach it from More. */
export const PORTAL_CHANGELOG_ROUTE: { key: string; path: string; label: string; icon: LucideIcon } = {
  key: 'CHANGELOG',
  path: '/changelog',
  label: 'Changelog',
  icon: History,
};

/** Paths reachable by a non-staff opus user without the portal redirect.
 *  `/changelog` is exempt: the history page is readable by every
 *  signed-in user (staff + portal), like /account. */
export const PORTAL_EXEMPT = /^\/(portal|account|notifications|offline|changelog)(\/|$)/;

/**
 * Requester-landing guard predicate (F12 brief §1.4): opus + signed-in +
 * roles resolved + non-staff + non-exempt workspace path → /portal.
 * Roles-pending renders the shell (no false redirect for custom staff tiers).
 */
export function shouldRedirectToPortal(args: {
  family: string;
  pathname: string;
  signedIn: boolean;
  rolesFetched: boolean;
  staff: boolean;
}): boolean {
  return (
    args.family === 'opus' &&
    args.signedIn &&
    args.rolesFetched &&
    !args.staff &&
    !PORTAL_EXEMPT.test(args.pathname)
  );
}

/** Family gate for the portal route group: non-opus families go to `/`. */
export function OpusPortalGate() {
  const family = useThemeFamily();
  if (family !== 'opus') return <Navigate to="/" replace />;
  return <OpusPortalShell />;
}

/** Phone tab bar (#485 pattern): Home / My requests / My devices / My software + More. */
const TAB_PATHS = ['/portal', '/portal/tickets', '/portal/assets', '/portal/licenses'];

export default function OpusPortalShell() {
  useOpusShellChrome('portal');
  const location = useLocation();
  const navRef = useRef<HTMLElement>(null);
  const [navFades, setNavFades] = useState({ left: false, right: false });
  const phone = usePhoneNavWidth();
  const [moreOpen, setMoreOpen] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const tabBarRef = useRef<HTMLElement>(null);
  const motionMode = useMotionMode();

  const tabRoutes = TAB_PATHS.map((to) => PORTAL_ROUTES.find((r) => r.path === to)).filter(
    (r): r is (typeof PORTAL_ROUTES)[number] => Boolean(r),
  );
  const sheetRoutes = [...PORTAL_ROUTES.filter((r) => !TAB_PATHS.includes(r.path)), PORTAL_CHANGELOG_ROUTE];

  const pathMatches = (to: string) =>
    to === '/portal' ? location.pathname === to : location.pathname === to || location.pathname.startsWith(`${to}/`);
  const onSheetRoute = sheetRoutes.some((r) => pathMatches(r.path));

  // Sliding indicator pills (C1; keys fold in `phone` for the remount —
  // see OpusShell). Portal parity: same pill over the ink-filled .on.
  const navActiveKey = phone ? '' : (PORTAL_ROUTES.find((r) => pathMatches(r.path))?.path ?? '');
  const tabActiveKey = phone
    ? (tabRoutes.find((r) => pathMatches(r.path))?.path ?? (moreOpen || onSheetRoute ? 'more' : ''))
    : '';
  useSlidingIndicator(navRef, navActiveKey);
  useSlidingIndicator(tabBarRef, tabActiveKey);
  const indClass = motionMode === 'full' ? ' mo-ind-on' : '';

  const closeMore = useCallback(() => {
    setMoreOpen(false);
    moreBtnRef.current?.focus();
  }, []);

  const sheetDrag = useSheetDrag(sheetRef, moreOpen, closeMore);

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

  // Scroll memory (C1): fresh = top, back = restore (see OpusShell).
  useShellScrollRestore(location.pathname);

  useEffect(() => {
    applyTheme();
    watchSystemTheme();
    setMoreOpen(false);
  }, [location.pathname]);

  const updateNavFades = useCallback(() => {
    const nav = navRef.current;
    if (!nav) return;
    const next = navEdgeFades(nav.scrollLeft, nav.clientWidth, nav.scrollWidth);
    setNavFades((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
  }, []);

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
    }
    updateNavFades();
  }, [location.pathname, phone, updateNavFades]);

  return (
    <div className="op-root op-portal">
      <UpdateToast />
      <header className="op-topbar op-p-bar">
        <NavLink
          to="/portal"
          className="op-brand op-p-brand"
          aria-label="ITMS Self Service portal home"
          onPointerDown={() => preloadPortalChunk('/portal')}
        >
          <span className="op-logo op-p-logo" aria-hidden="true">
            <img src="/favicon.svg" alt="" />
          </span>
          <span className="op-p-brand-text">
            <span className="op-brand-name">ITMS</span>
            <span className="op-p-brand-sub">Self Service</span>
          </span>
        </NavLink>
        {!phone && (
          <nav
            className={`op-nav${indClass}${navFades.left ? ' op-nav-fade-left' : ''}${navFades.right ? ' op-nav-fade-right' : ''}`}
            aria-label="Primary"
            ref={navRef}
          >
            <span className="mo-indicator op-nav-indicator" data-mo-indicator="" aria-hidden="true" />
            {PORTAL_ROUTES.map((r) => (
              <NavLink
                key={r.path}
                to={r.path}
                end={r.path === '/portal'}
                data-mo-key={r.path}
                onPointerDown={() => preloadPortalChunk(r.path)}
                className={({ isActive }) => (isActive ? 'op-navlink on' : 'op-navlink')}
                aria-current={pathMatches(r.path) ? 'page' : undefined}
              >
                {r.label}
              </NavLink>
            ))}
          </nav>
        )}

        <div className="op-bar-end">
          <NotificationsBell className="op-bell" />
          <OpusAccountMenu mode="portal" />
        </div>
      </header>

      <main className={location.pathname === '/portal' ? 'op-main op-p-main flush' : 'op-main op-p-main'}>
        {/* Keyed Suspense inside the shell (M5) — portal parity with the
            workspace shell; opacity-only wrapper, transform stays none. */}
        <PageTransition routeKey={location.pathname} skeleton={<OpusRouteSkeleton />}>
          <Outlet />
        </PageTransition>
      </main>

      {phone && (
        <>
          {moreOpen && (
            <>
              <div ref={scrimRef} className="op-sheet-scrim mo-scrim" onClick={closeMore} aria-hidden="true">
                <ScrimExitGhost targetRef={scrimRef} />
              </div>
              <div
                ref={sheetRef}
                role="dialog"
                aria-modal="true"
                aria-label="All pages"
                tabIndex={-1}
                className={`op-sheet mo-sheet${sheetDrag.dragging ? ' op-sheet-dragging' : ''}`}
                style={
                  sheetDrag.dragY > 0
                    ? { transform: `translateY(${sheetDrag.dragY}px)` }
                    : undefined
                }
              >
                <SheetExitGhost targetRef={sheetRef} />
                <div className="op-sheet-dragzone" {...sheetDrag.handlers}>
                  <span className="op-sheet-handle" aria-hidden="true" />
                  <div className="op-sheet-head">
                    <h2 className="op-sheet-title">All pages</h2>
                    <button type="button" className="op-iconbtn" onClick={closeMore} aria-label="Close all pages">
                      <X className="h-5 w-5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <h3 className="op-sheet-group">Portal</h3>
                <Stagger className="op-sheet-grid">
                  {sheetRoutes.map((r) => {
                    const current = pathMatches(r.path);
                    return (
                      <NavLink
                        key={r.path}
                        to={r.path}
                        aria-current={current ? 'page' : undefined}
                        className={current ? 'op-sheet-tile on' : 'op-sheet-tile'}
                        onPointerDown={() =>
                          r.path.startsWith('/portal')
                            ? preloadPortalChunk(r.path)
                            : preloadViewChunkForPath(r.path, 'opus')
                        }
                        onClick={() => setMoreOpen(false)}
                      >
                        <span className="op-sheet-tile-icon" aria-hidden="true">
                          <r.icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                        </span>
                        <span className="op-sheet-tile-label">{r.label}</span>
                      </NavLink>
                    );
                  })}
                </Stagger>
              </div>
            </>
          )}

          <nav className={`op-tabbar op-p-tabbar${indClass}`} aria-label="Primary" ref={tabBarRef}>
            <span className="mo-indicator op-tabbar-indicator" data-mo-indicator="" aria-hidden="true" />
            {tabRoutes.map((r) => (
              <NavLink
                key={r.path}
                to={r.path}
                end={r.path === '/portal'}
                data-mo-key={r.path}
                onPointerDown={() => preloadPortalChunk(r.path)}
                className={({ isActive }) => (isActive ? 'op-tab on' : 'op-tab')}
                aria-current={pathMatches(r.path) ? 'page' : undefined}
              >
                <r.icon className="h-5 w-5" aria-hidden="true" />
                <span>{r.label}</span>
              </NavLink>
            ))}
            <button
              ref={moreBtnRef}
              type="button"
              data-mo-key="more"
              className={moreOpen || onSheetRoute ? 'op-tab on' : 'op-tab'}
              aria-expanded={moreOpen}
              aria-haspopup="dialog"
              onClick={() => setMoreOpen((v) => !v)}
            >
              <Ellipsis className="h-5 w-5" aria-hidden="true" />
              <span>More</span>
            </button>
          </nav>
        </>
      )}
    </div>
  );
}
