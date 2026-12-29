import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { roleLabel } from '@/lib/roleLabel';
import AnimatedBackground from '@/components/AnimatedBackground';
import { LiquidGlassFilterBank } from '@/components/LiquidGlass';
import ThemeToggle from '@/components/ThemeToggle';
import { Button } from '@/components/Button';
import { applyTheme, watchSystemTheme } from '@/lib/theme';
import {
  ChevronUp,
  Download,
  KeyRound,
  LogOut,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import SidebarNav from '@/components/SidebarNav';
import QuickCapture from '@/components/QuickCapture';
import UpdateToast from '@/components/UpdateToast';
import BottomNav from '@/components/BottomNav';
import NotificationsBell from '@/components/NotificationsBell';
import { clearSession, getCachedUser, getRoles, logout } from '@/api/client';
import { dismissedBySameGesture, hidePopoverEl, useNativePopover } from '@/lib/popover';
import { usePwaInstallable } from '@/lib/pwa';
import { PageTransition } from '@/motion/PageTransition';
import { useExitGhost } from '@/motion/useExitGhost';

/**
 * Profile popover surface as its own component so useExitGhost's cleanup
 * runs on unmount (C13; mirrors ThemeToggle's ThemeMenuSurface). The
 * strip effect is declared BEFORE the ghost hook: it removes `popover`
 * first so the clone is not `display:none` outside the top layer; setup
 * re-asserts it for StrictMode remounts. Placement + popover wiring stay
 * in Layout untouched.
 */
function ProfileMenuSurface({
  menuRef,
  style,
  onKeyDown,
  children,
}: {
  menuRef: RefObject<HTMLDivElement | null>;
  style: CSSProperties;
  onKeyDown: ReactKeyboardHandler;
  children: ReactNode;
}) {
  useLayoutEffect(() => {
    menuRef.current?.setAttribute('popover', 'auto');
    return () => {
      menuRef.current?.removeAttribute('popover');
    };
  }, [menuRef]);
  useExitGhost(menuRef, 'menu');
  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Profile"
      popover="auto"
      onKeyDown={onKeyDown}
      style={style}
      className="mo-menu z-50 w-60 max-w-[calc(100vw-2rem)] rounded-xl border border-edge bg-surface p-1.5 shadow-xl"
    >
      {children}
    </div>
  );
}

type ReactKeyboardHandler = (e: React.KeyboardEvent<HTMLDivElement>) => void;

export default function Layout() {
  // User's persistent rail choice (collapsed / expanded), remembered across reloads.
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem('itms_sidebar_collapsed') === '1',
  );
  // Transient hover expand: when the collapsed rail is hovered it peeks open (overlay).
  const [hovering, setHovering] = useState(false);
  const [showIosTip, setShowIosTip] = useState(false);
  // Task 16 (UI-15): profile popover open state (user chip in the compact footer).
  // Native `popover` (`popover="auto"`): top-layer promotion, light-dismiss
  // and Escape are browser-owned; placement is measured-fixed from the chip
  // rect (a top-layer popover positions against the viewport, not its offset
  // parent, so the old absolute classes can't hold).
  const [profileOpen, setProfileOpen] = useState(false);
  const [profilePos, setProfilePos] = useState<{ bottom: number; left: number } | null>(null);
  const profileRef = useRef<HTMLDivElement>(null);
  const profileTriggerRef = useRef<HTMLButtonElement>(null);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const user = getCachedUser();
  const roles = useQuery({ queryKey: ['roles'], queryFn: getRoles, staleTime: 30_000 });
  const { installable, promptInstall } = usePwaInstallable();
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);

  // Effective sidebar width: hover temporarily overrides a user-collapsed rail so it
  // peeks open, then snaps back when the pointer leaves.
  const wide = !collapsed || hovering;

  const toggleSidebar = () => {
    setCollapsed((c) => {
      const next = !c;
      // Keep the user's persistent choice across reloads (matches itms_theme pattern).
      localStorage.setItem('itms_sidebar_collapsed', next ? '1' : '0');
      return next;
    });
  };

  // Rail parent click: expand a user-collapsed sidebar (group opening is
  // handled inside SidebarNav so the click both widens and reveals).
  const expandSidebar = () => {
    setCollapsed(false);
    localStorage.setItem('itms_sidebar_collapsed', '0');
  };

  const signOut = async () => {
    await logout().catch(() => {});
    await clearSession();
    navigate('/login', { replace: true });
  };

  const handleInstall = () => {
    if (installable) {
      promptInstall();
    } else if (isIOS) {
      setShowIosTip(true);
      window.setTimeout(() => setShowIosTip(false), 6000);
    }
  };

  // Task 16: measure + place the profile popover above the chip
  // synchronously after commit (before paint), same pattern as Select.
  useLayoutEffect(() => {
    if (!profileOpen) return;
    const r = profileTriggerRef.current?.getBoundingClientRect();
    if (!r) return;
    const width = 240; // w-60
    setProfilePos({
      bottom: window.innerHeight - r.top + 8,
      left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)),
    });
  }, [profileOpen]);

  // Native popover wiring: show on mount, sync state on light-dismiss /
  // Escape via `toggle`, manual fallback where the API is unsupported.
  useNativePopover(profileMenuRef, {
    open: profileOpen,
    onNativeDismiss: () => setProfileOpen(false),
    insideRefs: [profileRef, profileMenuRef],
  });

  const closeProfile = () => {
    hidePopoverEl(profileMenuRef.current);
    setProfileOpen(false);
  };

  useEffect(() => {
    // Any navigation closes the popover too.
    hidePopoverEl(profileMenuRef.current);
    setProfileOpen(false);
  }, [location.pathname]);

  const closeProfileOnEscape = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') closeProfile();
  };

  // Navigation contract: every navigation starts at the top and closes the
  // profile popover (above). The route entrance itself is PageTransition's
  // opacity-only .mo-page fade (motion.css) — there is NO View Transition
  // API call anywhere in this app; navigations are instant React swaps
  // plus that fade, and a transform on the wrapper would break fixed
  // children (sheets/drawers/dropdowns anchor to the viewport).
  useEffect(() => {
    applyTheme();
    watchSystemTheme();
    // Every navigation starts at the top (SPA convention). Phones resumed
    // mid-page and reported the dashboard actions as "missing" — they were
    // just scrolled above the fold; combined with the sticky actions row
    // this makes the add buttons effectively always reachable.
    window.scrollTo(0, 0);
  }, [location.pathname]);

  return (
    <div className="glass-refined-shell min-h-screen">
      <AnimatedBackground />
      <LiquidGlassFilterBank />
      <UpdateToast />
      <BottomNav />
      {/* Mobile top bar (sidebar is hidden <lg): brand + user + logout */}
      <header className="sticky top-0 z-40 flex items-center gap-2 border-b border-edge glass-chrome px-4 pt-[env(safe-area-inset-top)] lg:hidden">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent">
          <Network className="h-5 w-5" />
        </span>
        <span className="text-sm font-semibold text-primary">ITMS</span>
        <div className="ml-auto min-w-0 text-right leading-tight">
          <span className="block truncate text-xs text-secondary">{user?.name ?? user?.email ?? ''}</span>
          <span className="block text-[9px] text-muted">build {__BUILD_SHA__}</span>
        </div>
        <NotificationsBell />
        <Button
          type="button"
          onClick={handleInstall}
          aria-label="Install app"
          title={isIOS ? 'Install via Share → Add to Home Screen' : 'Install app'}
          variant="ghost"
          className="h-11 w-11 shrink-0 hover:text-accent"
        >
          <Download className="h-5 w-5" />
        </Button>
        <ThemeToggle className="h-11 w-11 rounded-lg text-secondary hover:text-accent" />
        <Button
          type="button"
          onClick={signOut}
          aria-label="Sign out"
          variant="ghost"
          className="h-11 w-11 shrink-0 hover:text-red-400"
        >
          <LogOut className="h-5 w-5" />
        </Button>
      </header>
      <aside
        onMouseEnter={() => setHovering(true)}
        onMouseLeave={() => setHovering(false)}
        // C13 (plan M16): NO width transition — collapse/expand and the
        // hover peek swap w-60/w-16 instantly. Animating width (with an
        // all-properties transition over blurred glass) laid out the whole shell
        // every toggle; the main region's margin-left swaps instantly too.
        className={cn(
          'fixed inset-y-0 left-0 hidden flex-col glass-chrome lg:flex lg:left-4 lg:top-4 lg:bottom-4 lg:rounded-[28px]',
          wide ? 'w-60' : 'w-16',
          // Transient hover peek overlays the page (higher z + shadow, content not pushed).
          hovering && collapsed && 'z-[60] shadow-2xl',
        )}
      >
        <div
          className={cn(
            'flex h-16 items-center border-b border-edge px-4',
            wide ? 'justify-start gap-3' : 'justify-center px-0',
          )}
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent">
            <Network className="h-4 w-4" />
          </span>
          {wide && (
            <span className="truncate text-sm font-semibold tracking-wide text-primary">
              ITMS
            </span>
          )}
          {wide && (
            <NotificationsBell className="ml-auto" />
          )}
        </div>

        {/* min-h-0 + overflow-y-auto: the nav scrolls internally so the footer
            (user card, collapse/sign-out, theme toggle) stays pinned even when
            15 items exceed a short viewport (#173: the toggle was pushed below
            the fold on hover-peek, which also renders the user card). */}
        <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
          <SidebarNav wide={wide} user={user} roles={roles.data} onExpandSidebar={expandSidebar} />
        </nav>

        {/* Quick Capture glass dock (bottom of the sidebar, above the footer). */}
        <div className="px-2 pb-1">
          <QuickCapture wide={wide} />
        </div>

        {/* Task 16 (UI-15): compact pinned footer — user chip (opens the
            profile popover) + theme switcher only. Change password,
            Install app, collapse/sign-out and the build hash moved into
            the popover, giving the nav the vertical room back (the
            Reports row clipped into Quick Capture at 1440×900). */}
        <div ref={profileRef} className="relative border-t border-edge">
          <div className="p-2">
            <Button
              ref={profileTriggerRef}
              type="button"
              onClick={() => {
                if (profileOpen) closeProfile();
                else if (!dismissedBySameGesture(profileRef.current)) setProfileOpen(true);
              }}
              onKeyDown={closeProfileOnEscape}
              aria-haspopup="menu"
              aria-expanded={profileOpen}
              aria-label={user ? `Profile: ${user.name ?? user.email}` : 'Profile'}
              title={user?.name ?? user?.email ?? 'Profile'}
              variant="ghost"
              fullWidth
              className={cn(
                'h-auto justify-start gap-3 px-3 py-2 text-sm',
                wide ? '' : 'justify-center px-0',
              )}
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent/15 text-xs font-semibold text-accent">
                {(user?.name ?? user?.email ?? '?').slice(0, 2).toUpperCase()}
              </span>
              {wide && (
                <>
                  <span className="min-w-0 flex-1 text-left leading-tight">
                    <span className="block truncate font-medium text-primary">
                      {user?.name ?? user?.email ?? 'Account'}
                    </span>
                    {user?.role && (
                      <span className="block truncate text-[11px] font-normal text-muted">
                        {roleLabel(user.role, roles.data)}
                      </span>
                    )}
                  </span>
                  <ChevronUp
                    className={cn(
                      'h-4 w-4 shrink-0 text-muted transition-transform',
                      profileOpen && 'rotate-180',
                    )}
                    aria-hidden="true"
                  />
                </>
              )}
            </Button>
          </div>
          {profileOpen && (
            // Measured-fixed popover above the chip. Unused inset sides
            // reset to auto + margin:0 to override the UA popover
            // stylesheet (`inset: 0` pins all four sides, `margin: auto`
            // centers; an over-constrained box ignores bottom/right).
            <ProfileMenuSurface
              menuRef={profileMenuRef}
              onKeyDown={closeProfileOnEscape}
              style={{ position: 'fixed', margin: 0, bottom: profilePos?.bottom ?? 0, left: profilePos?.left ?? 0, top: 'auto', right: 'auto' }}
            >
              <Link
                to="/account"
                role="menuitem"
                onClick={() => closeProfile()}
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-secondary transition-colors hover:bg-elevated hover:text-primary"
                title="Change password"
              >
                <KeyRound className="h-5 w-5 shrink-0" />
                <span>Change password</span>
              </Link>
              {installable && (
                <Button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeProfile();
                    promptInstall();
                  }}
                  variant="ghost"
                  fullWidth
                  className="justify-start gap-3 px-3 py-2 text-sm"
                  title="Install app"
                >
                  <Download className="h-5 w-5 shrink-0" />
                  <span>Install app</span>
                </Button>
              )}
              <Button
                type="button"
                role="menuitem"
                onClick={() => {
                  closeProfile();
                  toggleSidebar();
                }}
                variant="ghost"
                fullWidth
                aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                className="justify-start gap-3 px-3 py-2 text-sm"
              >
                {collapsed ? (
                  <PanelLeftOpen className="h-5 w-5 shrink-0" />
                ) : (
                  <PanelLeftClose className="h-5 w-5 shrink-0" />
                )}
                <span>{collapsed ? 'Expand' : 'Collapse'}</span>
              </Button>
              <Button
                type="button"
                role="menuitem"
                onClick={() => {
                  closeProfile();
                  void signOut();
                }}
                variant="ghost"
                fullWidth
                className="justify-start gap-3 px-3 py-2 text-sm hover:bg-red-500/10 hover:text-red-400"
                title="Sign out"
              >
                <LogOut className="h-5 w-5 shrink-0" />
                <span>Sign out</span>
              </Button>
              <p className="mt-1 border-t border-edge px-3 pb-1 pt-2 text-left text-[10px] text-muted">
                build {__BUILD_SHA__}
              </p>
            </ProfileMenuSurface>
          )}
        </div>

        <div className="px-2 pb-2">
          <div className={cn(wide ? 'px-2' : 'flex justify-center')}>
            <ThemeToggle showLabel={wide} direction="up" variant="ghost" className={cn('w-full', wide ? 'h-9 justify-start gap-3 px-3 py-2 text-sm' : 'h-9 w-9')} />
          </div>
        </div>
      </aside>

      {showIosTip && (
        <div className="mo-toast fixed right-4 top-[calc(2.8125rem+env(safe-area-inset-top))] z-[60] max-w-[260px] rounded-lg border border-edge2 bg-elevated px-3 py-2 text-xs text-primary shadow-2xl">
          Tap <b className="text-primary">Share</b> → <b className="text-primary">Add to Home Screen</b>{' '}
          to install ITMS like an app
        </div>
      )}

      <main
        className={cn(
          // No margin transition (C13/M16): lg:ml swaps instantly with the
          // sidebar width so the shell never layout-animates.
          'relative z-[1]',
          'ml-0 pb-24 lg:pb-8', // pb clears the mobile bottom nav (56px + safe area)
          // Desktop: lock the app to the viewport so the page itself never
          // scrolls — only the DataTable's inner overflow-y-auto (and this
          // wrapper, for any non-table overflow) scrolls. Removes the
          // redundant outer page scrollbar seen next to the window controls.
          'lg:flex lg:h-screen lg:flex-col lg:overflow-hidden',
          collapsed ? 'lg:ml-[5.5rem]' : 'lg:ml-[16.5rem]',
        )}
      >
        {/* Full-width scroll frame. Its scrollbar must sit at the window's
            far-right edge, so the max-w-7xl centering below CANNOT live on this
            frame — a centered 7xl box on a >1520px screen floats its scrollbar
            mid-window (the "scrollbar in the middle" bug). Keep this frame
            full-width with the page PADDING OWNED BY THE FRAME: vertical padding
            on an inner wrapper would count against the frame's scrollHeight and
            make it overflow a few px, re-adding a second (page) scrollbar next
            to a table's inner one. */}
        <div className="w-full flex-1 p-6 lg:min-h-0 lg:overflow-y-auto lg:p-8">
          {/* Centered, width-capped content column (readability width).
              No vertical padding here (see frame comment above).
              keyed by pathname: fresh entrance per route change.
              NOTE: opacity-only — a transform here would make every
              position:fixed descendant (sheets, drawers, dropdowns)
              position against this element instead of the viewport. */}
          <div className="mx-auto w-full max-w-7xl">
            {/* Route entrance: PageTransition keyed by pathname, opacity-only
                (.mo-page in motion.css; glass tempo = the default tokens).
                No View Transition API is used — the old comment here claimed
                one provided a crossfade, but no view-transition call exists
                in src; navigation is an instant swap plus this fade. The
                opacity-only rule matters: a transform (or filter/will-change)
                on this wrapper would re-anchor every position:fixed
                descendant (sheets, drawers, dropdowns) to this element
                instead of the viewport, and an opacity-0 entrance froze on
                iOS when the app was backgrounded — .mo-page starts at the
                0.4 fade floor and only applies under data-motion modes. */}
            <PageTransition
              routeKey={location.pathname}
              skeleton={
                <div role="status" aria-label="Loading page" className="grid gap-3">
                  <div className="h-4 w-2/5 animate-pulse rounded bg-elevated" />
                  <div className="h-4 animate-pulse rounded bg-elevated" />
                  <div className="h-4 w-3/4 animate-pulse rounded bg-elevated" />
                </div>
              }
            >
              <Outlet />
            </PageTransition>
          </div>
        </div>
      </main>
    </div>
  );
}
