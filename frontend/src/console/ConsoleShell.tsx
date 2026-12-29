import { useEffect } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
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

/** Counts shown beside Assets/Tickets in the console nav (metrics query is shared/cached). */
function useNavCounts(): Record<string, number> {
  const { data } = useQuery({ queryKey: ['metrics'], queryFn: getDashboardMetrics, staleTime: 60_000 });
  if (!data) return {};
  return { '/assets': data.asset_count, '/tickets': data.open_tickets };
}

/**
 * Persistent system strip (dir-c): answers "are we OK?" before any card.
 * Real metrics only — every value falls back to an honest `—` while loading
 * or on error; uptime has no API source, so it stays `—` rather than faking a number.
 */
export function SystemStrip() {
  const { data: m } = useQuery({ queryKey: ['metrics'], queryFn: getDashboardMetrics, staleTime: 60_000 });
  const breaches = m?.overdue_tickets ?? 0;
  const status = !m ? '—' : breaches > 0 ? 'DEGRADED' : 'OK';
  const dotCls = !m ? 'unknown' : breaches > 0 ? 'red' : breaches === 0 && (m?.high_priority_count ?? 0) > 0 ? 'amber' : '';
  const val = (n: number | undefined) => (n === undefined ? '—' : n.toLocaleString());
  return (
    <div className="con-strip" aria-label="System status">
      <span className="con-strip-item">
        <span className={`con-dot ${dotCls}`} aria-hidden="true" />
        STATUS <b>{status}</b>
      </span>
      <span className="con-strip-item" title="Uptime is not available from the API">
        UPTIME <b aria-label="Uptime unavailable">—</b>
      </span>
      <Link className="con-strip-item" to="/tickets?status=OPEN">
        QUEUE <b>{val(m?.open_tickets)}</b>
      </Link>
      <Link className="con-strip-item" to="/tickets?priority=HIGH">
        HIGH PRIORITY <b>{val(m?.high_priority_count)}</b>
      </Link>
      <Link className="con-strip-item" to="/tickets?overdue=true">
        BREACHES <b>{val(m?.overdue_tickets)}</b>
      </Link>
      <span className="con-strip-item" style={{ marginLeft: 'auto' }}>
        ASSETS <b>{val(m?.asset_count)}</b>
      </span>
    </div>
  );
}

/**
 * Console-family shell (P3): 196px dark ops sidebar with grouped nav + counts +
 * user footer on desktop; sticky top bar + the existing BottomNav (4 primaries
 * + More sheet — same pattern as glass) below lg. Renders <Outlet/> like Layout,
 * with the system strip at the top of every console page.
 */
export default function ConsoleShell() {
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
    <div className="con-root min-h-dvh">
      <UpdateToast />
      <BottomNav />

      {/* Mobile top bar */}
      <header className="con-topbar">
        <span className="con-logo" aria-hidden="true">IT</span>
        <span style={{ fontWeight: 700, fontSize: 15 }}>ITMS</span>
        <span className="con-mut" style={{ fontSize: 11 }}>build {__BUILD_SHA__}</span>
        <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 2 }}>
          <NotificationsBell />
          <NavLink to="/account" aria-label="Account settings" className="con-iconbtn">
            <UserRound className="h-5 w-5" aria-hidden="true" />
          </NavLink>
          <ThemeToggle className="con-iconbtn" />
          <button type="button" onClick={() => void signOut()} aria-label="Sign out" className="con-iconbtn">
            <LogOut className="h-5 w-5" aria-hidden="true" />
          </button>
        </span>
      </header>

      {/* Desktop sidebar */}
      <aside className="con-side" aria-label="Console navigation">
        <div className="con-brand">
          <span className="con-logo" aria-hidden="true">IT</span>
          <span>
            <b>ITMS</b>
            <small>Operator console</small>
          </span>
          <span style={{ marginLeft: 'auto' }}>
            <NotificationsBell />
          </span>
        </div>

        <nav className="min-h-0 flex-1 overflow-y-auto" aria-label="Primary">
          {groups.map((g) => (
            <div key={g.id}>
              {!g.single && <div className="con-navlabel">{g.label}</div>}
              {g.children.map(({ to, label, icon: Icon, end }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  className={({ isActive }) => (isActive ? 'con-nav on' : 'con-nav')}
                >
                  <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                  <span>{label}</span>
                  {counts[to] !== undefined && <span className="cnt">{counts[to]}</span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className="con-sidefoot">
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '0 2px 10px' }}>
            <NavLink
              to="/account"
              aria-label="Account settings"
              style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0, flex: 1, textDecoration: 'none', borderRadius: 7 }}
            >
              <span className="con-av" aria-hidden="true">{initials}</span>
              <span style={{ minWidth: 0, flex: 1, lineHeight: 1.25 }}>
                <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--con-ink)', fontWeight: 600 }}>
                  {user?.name ?? user?.email ?? 'Account'}
                </span>
                <span style={{ display: 'block', fontSize: 11, color: 'var(--con-muted)' }}>
                  {roleLabel(user?.role, roles.data)} · build {__BUILD_SHA__}
                </span>
              </span>
            </NavLink>
            <button type="button" onClick={() => void signOut()} aria-label="Sign out" title="Sign out" className="con-iconbtn">
              <LogOut className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
          <ThemeToggle showLabel direction="up" variant="ghost" className="con-btn" />
        </div>
      </aside>

      <main className="con-main">
        <SystemStrip />
        {/* Opacity-only route entrance at console tempo (.mo-page tokens);
            the system strip stays persistent across navigations. */}
        <PageTransition
          routeKey={location.pathname}
          skeleton={
            <div role="status" aria-label="Loading page" style={{ display: 'grid', gap: 12 }}>
              <div className="con-skel" style={{ width: '40%' }} />
              <div className="con-skel" />
              <div className="con-skel" style={{ width: '75%' }} />
            </div>
          }
        >
          <Outlet />
        </PageTransition>
      </main>
    </div>
  );
}
