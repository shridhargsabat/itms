import { useEffect } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { LogOut, UserRound } from 'lucide-react';
import { clearSession, getCachedUser, getDashboardMetrics, getRoles, logout } from '@/api/client';
import { roleLabel } from '@/lib/roleLabel';
import { visibleNavGroups } from '@/lib/nav';
import { applyTheme, watchSystemTheme } from '@/lib/theme';
import BottomNav from '@/components/BottomNav';
import NotificationsBell from '@/components/NotificationsBell';
import ThemeToggle from '@/components/ThemeToggle';
import UpdateToast from '@/components/UpdateToast';
import { PageTransition } from '@/motion/PageTransition';

/** Counts shown beside Assets/Tickets in the neu nav (metrics query is shared/cached). */
function useNavCounts(): Record<string, number> {
  const { data } = useQuery({ queryKey: ['metrics'], queryFn: getDashboardMetrics, staleTime: 60_000 });
  if (!data) return {};
  return { '/assets': data.asset_count, '/tickets': data.open_tickets };
}

/**
 * Neu-family shell (P6 slice 1): raised slabs on one neu surface, grouped nav
 * + counts + user footer in a 232px sidebar on desktop; sticky top bar + the
 * existing BottomNav (4 primaries + More sheet — same pattern as calm/console)
 * below lg. Renders <Outlet/> like Layout. Routes neu has not registered fall
 * back to the glass views inside this shell.
 */
export default function NeuShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const user = getCachedUser();
  const roles = useQuery({ queryKey: ['roles'], queryFn: getRoles, staleTime: 30_000 });
  const counts = useNavCounts();
  const groups = visibleNavGroups(user, roles.data);
  const initials = (user?.name ?? user?.email ?? '?').slice(0, 2).toUpperCase();

  useEffect(() => {
    applyTheme();
    watchSystemTheme();
    window.scrollTo(0, 0);
  }, [location.pathname]);

  const signOut = async () => {
    await logout().catch(() => {});
    await clearSession();
    navigate('/login', { replace: true });
  };

  return (
    <div className="neu-ground neu-root min-h-dvh">
      <UpdateToast />
      <BottomNav />

      {/* Mobile top bar */}
      <header className="neu-topbar">
        <span className="neu-logo" aria-hidden="true">IT</span>
        <span style={{ fontWeight: 700, fontSize: 15 }}>ITMS</span>
        <span className="neu-mut" style={{ fontSize: 11 }}>build {__BUILD_SHA__}</span>
        <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
          <NotificationsBell />
          <NavLink to="/account" aria-label="Account settings" className="neu-iconbtn">
            <UserRound className="h-5 w-5" aria-hidden="true" />
          </NavLink>
          <ThemeToggle className="neu-iconbtn" />
          <button type="button" onClick={() => void signOut()} aria-label="Sign out" className="neu-iconbtn">
            <LogOut className="h-5 w-5" aria-hidden="true" />
          </button>
        </span>
      </header>

      {/* Desktop sidebar */}
      <aside className="neu-side" aria-label="Neu navigation">
        <div className="neu-brand">
          <span className="neu-logo" aria-hidden="true">IT</span>
          <span>
            <b>ITMS</b>
            <small>Neu workspace</small>
          </span>
          <span style={{ marginLeft: 'auto' }}>
            <NotificationsBell />
          </span>
        </div>

        <nav className="min-h-0 flex-1 overflow-y-auto" aria-label="Primary">
          {groups.map((g) => (
            <div key={g.id}>
              {!g.single && <div className="neu-navlabel">{g.label}</div>}
              {g.children.map(({ to, label, icon: Icon, end }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  className={({ isActive }) => (isActive ? 'neu-nav on' : 'neu-nav')}
                >
                  <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                  <span>{label}</span>
                  {counts[to] !== undefined && <span className="cnt">{counts[to]}</span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className="neu-sidefoot">
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '0 2px 10px' }}>
            <NavLink
              to="/account"
              aria-label="Account settings"
              style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0, flex: 1, textDecoration: 'none', borderRadius: 7 }}
            >
              <span className="neu-av" aria-hidden="true">{initials}</span>
              <span style={{ minWidth: 0, flex: 1, lineHeight: 1.25 }}>
                <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--neu-ink)', fontWeight: 600 }}>
                  {user?.name ?? user?.email ?? 'Account'}
                </span>
                <span style={{ display: 'block', fontSize: 11, color: 'var(--neu-muted)' }}>
                  {roleLabel(user?.role, roles.data)} · build {__BUILD_SHA__}
                </span>
              </span>
            </NavLink>
            <button type="button" onClick={() => void signOut()} aria-label="Sign out" title="Sign out" className="neu-iconbtn">
              <LogOut className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
          <ThemeToggle showLabel direction="up" variant="ghost" className="neu-btn" />
        </div>
      </aside>

      <main className="neu-main">
        {/* Opacity-only route entrance at neu tempo (.mo-page tokens). */}
        <PageTransition
          routeKey={location.pathname}
          skeleton={
            <div role="status" aria-label="Loading page" style={{ display: 'grid', gap: 12 }}>
              <div className="neu-skel" style={{ width: '40%' }} />
              <div className="neu-skel" />
              <div className="neu-skel" style={{ width: '75%' }} />
            </div>
          }
        >
          <Outlet />
        </PageTransition>
      </main>
    </div>
  );
}
