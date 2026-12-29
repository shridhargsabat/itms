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

/** Counts shown beside Assets/Tickets in the calm nav (metrics query is shared/cached). */
function useNavCounts(): Record<string, number> {
  const { data } = useQuery({ queryKey: ['metrics'], queryFn: getDashboardMetrics, staleTime: 60_000 });
  if (!data) return {};
  return { '/assets': data.asset_count, '/tickets': data.open_tickets };
}

/**
 * Calm-family shell (P1): flat 232px sidebar with grouped nav + counts +
 * user footer on desktop; sticky top bar + the existing BottomNav (4 primaries
 * + More sheet — same pattern as glass) below lg. Renders <Outlet/> like Layout.
 */
export default function CalmShell() {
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
    <div className="calm-root min-h-dvh">
      <UpdateToast />
      <BottomNav />

      {/* Mobile top bar */}
      <header className="calm-topbar">
        <span className="calm-logo" aria-hidden="true">IT</span>
        <span style={{ fontWeight: 700, fontSize: 15 }}>ITMS</span>
        <span className="calm-mut" style={{ fontSize: 11 }}>build {__BUILD_SHA__}</span>
        <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 2 }}>
          <NotificationsBell />
          <NavLink to="/account" aria-label="Account settings" className="calm-iconbtn">
            <UserRound className="h-5 w-5" aria-hidden="true" />
          </NavLink>
          <ThemeToggle className="calm-iconbtn" />
          <button type="button" onClick={() => void signOut()} aria-label="Sign out" className="calm-iconbtn">
            <LogOut className="h-5 w-5" aria-hidden="true" />
          </button>
        </span>
      </header>

      {/* Desktop sidebar */}
      <aside className="calm-side" aria-label="Calm navigation">
        <div className="calm-brand">
          <span className="calm-logo" aria-hidden="true">IT</span>
          <span>
            <b>ITMS</b>
            <small>Calm workspace</small>
          </span>
          <span style={{ marginLeft: 'auto' }}>
            <NotificationsBell />
          </span>
        </div>

        <nav className="min-h-0 flex-1 overflow-y-auto" aria-label="Primary">
          {groups.map((g) => (
            <div key={g.id}>
              {!g.single && <div className="calm-navlabel">{g.label}</div>}
              {g.children.map(({ to, label, icon: Icon, end }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  className={({ isActive }) => (isActive ? 'calm-nav on' : 'calm-nav')}
                >
                  <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                  <span>{label}</span>
                  {counts[to] !== undefined && <span className="cnt">{counts[to]}</span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className="calm-sidefoot">
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '0 2px 10px' }}>
            <NavLink
              to="/account"
              aria-label="Account settings"
              style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0, flex: 1, textDecoration: 'none', borderRadius: 7 }}
            >
              <span className="calm-av" aria-hidden="true">{initials}</span>
              <span style={{ minWidth: 0, flex: 1, lineHeight: 1.25 }}>
                <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--calm-ink)', fontWeight: 600 }}>
                  {user?.name ?? user?.email ?? 'Account'}
                </span>
                <span style={{ display: 'block', fontSize: 11, color: 'var(--calm-muted)' }}>
                  {roleLabel(user?.role, roles.data)} · build {__BUILD_SHA__}
                </span>
              </span>
            </NavLink>
            <button type="button" onClick={() => void signOut()} aria-label="Sign out" title="Sign out" className="calm-iconbtn">
              <LogOut className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
          <ThemeToggle showLabel direction="up" variant="ghost" className="calm-btn" />
        </div>
      </aside>

      <main className="calm-main">
        {/* Opacity-only route entrance at calm tempo (.mo-page tokens);
            scroll-to-top effect above stays the navigation contract. */}
        <PageTransition
          routeKey={location.pathname}
          skeleton={
            <div role="status" aria-label="Loading page" style={{ display: 'grid', gap: 12 }}>
              <div className="calm-skel" style={{ width: '40%' }} />
              <div className="calm-skel" />
              <div className="calm-skel" style={{ width: '75%' }} />
            </div>
          }
        >
          <Outlet />
        </PageTransition>
      </main>
    </div>
  );
}
