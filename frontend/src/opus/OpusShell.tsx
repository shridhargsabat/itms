import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  BarChart3,
  ChevronDown,
  Ellipsis,
  House,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  Monitor,
  ShieldCheck,
  Ticket,
  UserRoundCheck,
  X,
  type LucideIcon,
} from 'lucide-react';
import { getRoles } from '@/api/client';
import { useMe } from '@/lib/useMe';
import { isStaffUser } from '@/lib/roleLabel';
import { visibleNavGroups, type NavChild } from '@/lib/nav';
import { applyTheme, watchSystemTheme } from '@/lib/theme';
import { startIosViewportSettle } from '@/lib/iosViewport';
import NotificationsBell from '@/components/NotificationsBell';
import UpdateToast from '@/components/UpdateToast';
import { OpusAccountMenu, OpusMenu } from './ui';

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

// /portal routes landed in F12 (#458); the staff portal link is live.
export const OPUS_PORTAL_AVAILABLE = true;

/**
 * Static html canvas paint + iOS viewport settle for opus shells.
 * Sets `data-opus-shell="workspace"|"portal"` on <html> for the mounted
 * lifetime (restoring any previous value on unmount) so the phone
 * ≤640px canvas rules in opus.css key off a plain attribute — never
 * `:has()`, whose dynamic invalidation WebKit misses at first paint
 * (the cream band under the tab bar on first iPhone PWA launch).
 * Also starts the guarded iOS standalone viewport-settle nudge.
 */
export function useOpusShellChrome(kind: 'workspace' | 'portal'): void {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const el = document.documentElement;
    const prev = el.getAttribute('data-opus-shell');
    el.setAttribute('data-opus-shell', kind);
    return () => {
      if (prev === null) el.removeAttribute('data-opus-shell');
      else el.setAttribute('data-opus-shell', prev);
    };
  }, [kind]);

  useEffect(() => startIosViewportSettle(), []);
}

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

/**
 * Drag-down dismiss thresholds for the phone More sheet: a release past
 * 30% of the sheet height dismisses, as does a fast downward flick
 * (≥0.5px/ms) after at least 24px of travel — the travel floor keeps a
 * jittery tap-release from reading as a flick. Pure so the boundary
 * logic is unit-testable without pointer events.
 */
export function shouldDismissSheet(deltaY: number, sheetHeight: number, velocityY = 0): boolean {
  if (!Number.isFinite(deltaY) || deltaY <= 0) return false;
  const height = Number.isFinite(sheetHeight) && sheetHeight > 0 ? sheetHeight : 0;
  if (height > 0 && deltaY > height * 0.3) return true;
  const velocity = Number.isFinite(velocityY) ? velocityY : 0;
  return deltaY >= 24 && velocity >= 0.5;
}

interface SheetDragState {
  pointerId: number;
  startY: number;
  lastY: number;
  lastT: number;
  velocity: number;
}

/**
 * Drag-to-dismiss for the More sheet, bound to the handle + header row
 * only (the tile grid keeps its own scrolling). Pointer capture keeps
 * move/up flowing to the drag zone; the sheet follows translateY live
 * with no transition while dragging, then either dismisses via
 * `onDismiss` (the shell's closeMore) or animates back to 0. A drag past
 * 8px suppresses the click that pointer capture would otherwise deliver
 * on release, so a drag starting on the header can never fire the X
 * button (or navigate) by accident.
 */
export function useSheetDrag(
  sheetRef: RefObject<HTMLDivElement | null>,
  active: boolean,
  onDismiss: () => void,
) {
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<SheetDragState | null>(null);
  const suppressClickRef = useRef(false);
  // `onDismiss` identity changes with the shell's closeMore memo only;
  // routing through a ref keeps the pointer handlers stable.
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    if (!active) {
      dragRef.current = null;
      // A drag-dismiss sets suppressClickRef for the click trailing
      // that very drag; it must not survive the close, or it swallows
      // the first Close tap after the sheet is reopened.
      suppressClickRef.current = false;
      setDragY(0);
      setDragging(false);
    }
  }, [active]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current) return;
    // A fresh press starts a new gesture: any suppression left over
    // from a previous drag is stale and must not eat this gesture's
    // trailing click (endDrag re-arms it if this drag travels >8px).
    suppressClickRef.current = false;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Capture is an enhancement; jsdom and stressed browsers may refuse.
    }
    dragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      lastY: e.clientY,
      lastT: e.timeStamp,
      velocity: 0,
    };
    setDragging(true);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dt = e.timeStamp - drag.lastT;
    // Sub-4ms segments carry no trustworthy velocity (coalesced/stamped
    // events); real pointermove streams run 8–16ms apart.
    if (dt >= 4) drag.velocity = (e.clientY - drag.lastY) / dt;
    drag.lastY = e.clientY;
    drag.lastT = e.timeStamp;
    setDragY(Math.max(0, e.clientY - drag.startY));
  };

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    dragRef.current = null;
    const deltaY = Math.max(0, e.clientY - drag.startY);
    // A finger held still before release is not a flick: the last
    // segment's velocity only counts inside a fresh 100ms window.
    const velocity = e.timeStamp - drag.lastT <= 100 ? drag.velocity : 0;
    const sheet = sheetRef.current;
    const height = sheet ? sheet.getBoundingClientRect().height || sheet.offsetHeight : 0;
    if (deltaY > 8) suppressClickRef.current = true;
    setDragging(false);
    setDragY(0);
    if (!cancelled && shouldDismissSheet(deltaY, height, velocity)) {
      dismissRef.current();
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => endDrag(e, false);
  const onPointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => endDrag(e, true);

  const onClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!suppressClickRef.current) return;
    suppressClickRef.current = false;
    e.preventDefault();
    e.stopPropagation();
  };

  return {
    dragY,
    dragging,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onClickCapture },
  };
}

export default function OpusShell() {
  useOpusShellChrome('workspace');
  const location = useLocation();
  const navRef = useRef<HTMLElement>(null);
  const [navFades, setNavFades] = useState({ left: false, right: false });
  const user = useMe();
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
  // Desktop More parity with the phone tab bar (audit #5): when the
  // current route lives under the desktop More menu, its trigger lights
  // up as the active item and names the current page.
  const currentRest = rest.find((c) => pathMatches(c.to, c.end));

  // Sheet dismissal (shared BottomNav pattern): Escape/scrim return focus
  // to the More trigger; link clicks navigate and let the pathname effect
  // close the sheet without stealing focus back.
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

  return (
    <div className="op-root">
      <UpdateToast />
      <header className="op-topbar">
        {/* Inner row carries the shared page container (audit #20) so the
            brand/account edges align with <main>'s content edges; the
            header itself keeps the full-bleed background + border. */}
        <div className="op-topbar-inner">
        <NavLink to="/" className="op-brand" aria-label="ITMS home">
          <span className="op-logo" aria-hidden="true">
            IT
          </span>
          <span className="op-brand-name">ITMS</span>
        </NavLink>

        {/* Desktop/tablet primary strip — unmounted at ≤640px (tab bar
            below takes over), so only one Primary nav exists at a time.
            F1 (QA t_6bf024ad): the More trigger is NOT part of this
            scroller — it sits in the pinned .op-nav-more slot after the
            strip, so at ~900-1000px widths (where the strip scrolls) it
            stays visible/hit-testable at rest instead of clipped past
            the scroller's right edge. DOM order is unchanged (primaries,
            then More, then bell/account); phone keeps its .op-sheet. */}
        {!phone && (
        <>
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
        </nav>
        {rest.length > 0 && (
          <div className="op-nav-more">
            <OpusMenu
              label="More"
              trigger={(props) => (
                <button
                  type="button"
                  className={currentRest ? 'op-navlink on' : 'op-navlink'}
                  aria-current={currentRest ? 'page' : undefined}
                  aria-label={currentRest ? `More menu, current page ${currentRest.label}` : undefined}
                  {...props}
                >
                  {currentRest ? currentRest.label : 'More'}
                  <ChevronDown className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            >
              {(close) => (
                <>
                  {rest.map((c) => {
                    const current = pathMatches(c.to, c.end);
                    return (
                      <NavLink
                        key={c.to}
                        to={c.to}
                        className={current ? 'op-menu-row on' : 'op-menu-row'}
                        role="menuitem"
                        aria-current={current ? 'page' : undefined}
                        onClick={close}
                      >
                        <c.icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                        <span>{c.label}</span>
                      </NavLink>
                    );
                  })}
                </>
              )}
            </OpusMenu>
          </div>
        )}
        </>
        )}

        <div className="op-bar-end">
          <NotificationsBell className="op-bell" />
          <OpusAccountMenu mode="workspace" />
        </div>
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
                className={`op-sheet${sheetDrag.dragging ? ' op-sheet-dragging' : ''}`}
                style={
                  sheetDrag.dragY > 0
                    ? { transform: `translateY(${sheetDrag.dragY}px)` }
                    : undefined
                }
              >
                <div className="op-sheet-dragzone" {...sheetDrag.handlers}>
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
                </div>
                {sheetPrimaries.length > 0 && (
                  <>
                    <h3 className="op-sheet-group">Pages</h3>
                    <div className="op-sheet-grid">
                      {sheetPrimaries.map((p) => {
                        const Icon = visibleByPath.get(p.to)?.icon ?? PRIMARY_FALLBACK_ICONS[p.to] ?? House;
                        const current = pathMatches(p.to, p.end);
                        return (
                          <NavLink
                            key={p.to}
                            to={p.to}
                            end={p.end}
                            aria-current={current ? 'page' : undefined}
                            className={current ? 'op-sheet-tile on' : 'op-sheet-tile'}
                            onClick={() => setMoreOpen(false)}
                          >
                            <span className="op-sheet-tile-icon" aria-hidden="true">
                              <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                            </span>
                            <span className="op-sheet-tile-label">{p.label}</span>
                          </NavLink>
                        );
                      })}
                    </div>
                  </>
                )}
                {sheetRestGroups.map((g) => (
                  <div key={g.id}>
                    <h3 className="op-sheet-group">{g.label}</h3>
                    <div className="op-sheet-grid">
                      {g.children.map((c) => {
                        const current = pathMatches(c.to, c.end);
                        return (
                          <NavLink
                            key={c.to}
                            to={c.to}
                            end={c.end}
                            aria-current={current ? 'page' : undefined}
                            className={current ? 'op-sheet-tile on' : 'op-sheet-tile'}
                            onClick={() => setMoreOpen(false)}
                          >
                            <span className="op-sheet-tile-icon" aria-hidden="true">
                              <c.icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                            </span>
                            <span className="op-sheet-tile-label">{c.label}</span>
                          </NavLink>
                        );
                      })}
                    </div>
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
