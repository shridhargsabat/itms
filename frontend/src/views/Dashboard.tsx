import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import { PriorityBadge } from '@/components/TicketBadge';
import SlaChip from '@/components/SlaChip';
import BentoCard from '@/components/BentoCard';
import { Button } from '@/components/Button';
import {
  Activity,
  AlertTriangle,
  Monitor,
  Play,
  Plus,
  ShieldCheck,
  Ticket,
} from 'lucide-react';
import {
  Link } from 'react-router-dom';
import {
  ApiError, getAuditLog, getDashboardMetrics, getCachedUser, listOverdueTickets } from '@/api/client';
import type { DashboardMetrics } from '@/api/types';
import Modal from '@/components/Modal';
import NewTicketForm from '@/components/NewTicketForm';
import AddAssetButton from '@/components/AddAssetButton';
import EmptyState from '@/components/EmptyState';
import VelocityChart from '@/components/VelocityChart';
import ExpiringSoon from '@/components/ExpiringSoon';
import ServiceQueue from '@/components/ServiceQueue';
import { getResolvedTheme, onThemeChanged, setThemeMode } from '@/lib/theme';
import { THEME_REGISTRY } from '@/lib/theme-registry';
import {
  cn, formatDate } from '@/lib/utils';

/** One KPI lens: whole lens is a Link, visual identical to the reference. */
type KpiLens = {
  label: string;
  to: string;
  /** Solid dot color behind the icon (reference verbatim). */
  dot: string;
  icon: LucideIcon;
  value: (m: DashboardMetrics) => number;
  sub: (m: DashboardMetrics) => string;
};

const KPI_LENSES: KpiLens[] = [
  { label: 'Total Assets', to: '/assets', dot: '#007AFF', icon: Monitor, value: (m) => m.asset_count, sub: (m) => `${m.in_stock_count} in stock` },
  { label: 'Open Tickets', to: '/tickets?status=OPEN', dot: '#AF52DE', icon: Ticket, value: (m) => m.open_tickets, sub: (m) => `${m.tickets_by_priority.find((b) => b.key === 'HIGH')?.count ?? 0} high priority` },
  { label: 'SLA Escalated', to: '/tickets?overdue=true', dot: '#FF3B30', icon: AlertTriangle, value: (m) => m.overdue_tickets, sub: () => 'Breach monitor' },
  { label: 'Warranty & License', to: '/warranty', dot: '#FF9500', icon: ShieldCheck, value: (m) => m.warranty_alerts_count + m.license_alerts, sub: () => 'Expiring ≤ 45d' },
];

const SECONDARY_PILLS: Array<{ label: string; to: string; value: (m: DashboardMetrics) => number }> = [
  { label: 'Onboarding Overdue', to: '/onboarding', value: (m) => m.onboarding_overdue },
  { label: 'Open Requests', to: '/requests', value: (m) => m.open_requests },
];

/**
 * Day / Night Glass quick toggle (reference toolbar). Active state follows
 * the resolved theme (any surface can change it) via getResolvedTheme() +
 * onThemeChanged; clicks push light/dark through setThemeMode (server push
 * included — this is a logged-in surface).
 */
function DayNightToggle() {
  const [resolved, setResolved] = useState(() => getResolvedTheme());

  useEffect(() => onThemeChanged(() => setResolved(getResolvedTheme())), []);

  const isNight = THEME_REGISTRY[resolved]?.dark ?? false;

  return (
    <div className="liquid-glass-pill flex items-center rounded-full p-1">
      <button
        type="button"
        aria-pressed={!isNight}
        onClick={() => setThemeMode('light')}
        className={`rounded-full px-3 py-1 text-xs font-medium transition ${!isNight ? 'bg-white text-slate-900 shadow-xs' : 'text-white/70'}`}
      >
        Day Glass
      </button>
      <button
        type="button"
        aria-pressed={isNight}
        onClick={() => setThemeMode('dark')}
        className={`rounded-full px-3 py-1 text-xs font-medium transition ${isNight ? 'bg-white/25 text-white shadow-xs' : 'text-slate-600'}`}
      >
        Night Glass
      </button>
    </div>
  );
}

function OverdueTickets() {
  const SLA_HOURS: Record<string, number> = { URGENT: 4, HIGH: 8, MEDIUM: 24, LOW: 72 };
  const isAdmin = getCachedUser()?.role === 'ADMIN';
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['overdue-tickets'],
    queryFn: () => listOverdueTickets(5),
    refetchInterval: 60_000,
    enabled: isAdmin,
  });
  const navigate = useNavigate();
  if (!isAdmin) return null;
  if (isError) {
    return (
      <section role="alert" className="rounded-2xl glass-card border-red-500/20 bg-red-500/5 p-4">
        <h2 className="text-sm font-semibold text-primary">SLA Overdue</h2>
        <p className="mt-1 text-xs text-muted">
          Couldn&apos;t load overdue tickets
          {error instanceof Error ? ` — ${error.message}` : '.'}
        </p>
        <Button type="button" variant="secondary" size="sm" onClick={() => refetch()} className="mt-3">
          Retry
        </Button>
      </section>
    );
  }
  const rows = data?.items ?? [];
  if (isLoading || rows.length === 0) return null;
  return (
    <section className="rounded-2xl glass-card border-red-500/20 bg-red-500/5 p-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-primary">SLA Overdue</h2>
        <Button
          type="button"
          onClick={() => navigate('/tickets?overdue=true')}
          variant="text"
          className="text-xs"
        >
          View all →
        </Button>
      </div>
      <div className="flex flex-col gap-2">
        {rows.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => navigate(`/tickets?open=${t.id}`)}
            className="flex items-center gap-3 rounded-xl glass-card p-2.5 text-left transition-colors"
          >
            <span className="font-mono text-xs text-red-700 dark:text-red-400">{t.ticket_number}</span>
            <span className="min-w-0 flex-1 truncate text-sm text-secondary">{t.title}</span>
            <PriorityBadge priority={t.priority} />
            <SlaChip dueAt={t.sla_due_at} policyHours={SLA_HOURS[t.priority]} />
          </button>
        ))}
      </div>
    </section>
  );
}

function CountUp({ value }: { value: number }) {
  const [display, setDisplay] = useState(0);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setDisplay(value);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const dur = 650;
    const tick = (t: number) => {
      const p = Math.min((t - t0) / dur, 1);
      setDisplay(Math.round(value * (1 - Math.pow(1 - p, 3)))); // ease-out cubic
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);

  return <>{display}</>;
}

export default function Dashboard() {
  const [newOpen, setNewOpen] = useState(false);
  // R4-FE-05 (#313): mirror Tickets.tsx — NewTicketForm reports its pending
  // state so the hosting Modal blocks dismissal (scrim/X/Escape) mid-create.
  const [newTicketPending, setNewTicketPending] = useState(false);
  const [paused, setPaused] = useState(false);

  const metrics = useQuery({ queryKey: ['metrics'], queryFn: getDashboardMetrics });
  const audit = useQuery({
    queryKey: ['audit'],
    queryFn: () => getAuditLog({ limit: 10 }),
    refetchInterval: paused ? false : 30_000,
  });

  return (
    <div className="glass-refined space-y-6">
      {/* Sticky floating toolbar: Day/Night toggle + actions stay visible
          while scrolling (phones resumed mid-page reported them as 'missing'
          when they were scrolled above the fold). Sticky offsets preserved
          from the previous PageHeader row. */}
      <header
        data-testid="dashboard-toolbar"
        className="liquid-glass-panel rounded-[26px] sticky top-[calc(2.8125rem+env(safe-area-inset-top))] z-30 flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5 lg:top-0"
      >
        <div>
          <div className="text-[11px] font-medium text-muted">
            Inventory, tickets and recent activity at a glance.
          </div>
          <h1 className="text-lg font-semibold tracking-tight text-primary sm:text-xl">
            Dashboard
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DayNightToggle />
          <AddAssetButton />
          <Button
            type="button"
            onClick={() => setNewOpen(true)}
            variant="primary"
            size="lg"
            className="liquid-glass-btn-primary"
            leftIcon={<Plus className="h-4 w-4" />}
          >
            New Ticket
          </Button>
        </div>
      </header>

      {metrics.isError && (
        <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3">
          <p className="text-sm text-red-700 dark:text-red-400">
            Failed to load metrics:{' '}
            {metrics.error instanceof Error ? metrics.error.message : 'unknown error'}
          </p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={metrics.isFetching}
            onClick={() => void metrics.refetch()}
            className="mt-2"
          >
            Retry
          </Button>
        </div>
      )}

      {/* KPI lenses: whole lens is a Link (drill-down nav preserved),
          visual identical to the reference. */}
      <section data-testid="kpi-lenses" className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        {KPI_LENSES.map((k) => (
          <Link
            key={k.label}
            to={k.to}
            className="liquid-glass-panel min-w-0 rounded-[26px] p-5 transition-transform hover:-translate-y-0.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs font-medium text-secondary">{k.label}</span>
              <div
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white"
                style={{ backgroundColor: k.dot }}
              >
                <k.icon className="h-4 w-4" />
              </div>
            </div>
            {metrics.isLoading ? (
              <div className="mt-3 h-9 w-20 animate-pulse rounded bg-elevated" />
            ) : metrics.isError && !metrics.data ? (
              // GL-TKT-FE-04 (#348): a failed fetch must not read as confident 0s.
              <div className="mt-3 text-3xl font-bold tracking-tight text-primary">—</div>
            ) : (
              <div className="mt-3 text-3xl font-bold tracking-tight text-primary">
                <CountUp value={metrics.data ? k.value(metrics.data) : 0} />
              </div>
            )}
            <div className="mt-1 truncate text-xs text-muted">
              {metrics.data ? k.sub(metrics.data) : '—'}
            </div>
          </Link>
        ))}
      </section>

      {/* Secondary metric pills. */}
      <section data-testid="secondary-pills" className="flex flex-wrap gap-2">
        {SECONDARY_PILLS.map((pill) => (
          <Link
            key={pill.to}
            to={pill.to}
            className="liquid-glass-pill flex min-w-0 items-center gap-2 rounded-full px-4 py-2 text-xs font-medium text-secondary"
          >
            <span className="truncate">{pill.label}</span>
            <span className="shrink-0 font-semibold tabular-nums text-primary">
              {metrics.isLoading ? (
                '…'
              ) : metrics.isError && !metrics.data ? (
                '—'
              ) : (
                <CountUp value={metrics.data ? pill.value(metrics.data) : 0} />
              )}
            </span>
          </Link>
        ))}
      </section>

      {/* Analytics row: velocity chart (8) + Expiring Soon stack (4),
          both live. Panels are direct grid children so they stretch to
          equal height. */}
      <section data-testid="analytics-row" className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <VelocityChart className="xl:col-span-8" />
        <ExpiringSoon className="xl:col-span-4" />
      </section>

      {/* Live service queue (Task 9): below analytics, above activity. */}
      <ServiceQueue />

      {/* Recent Activity: EXACT existing header + feed, unchanged
          behavior (30s refetch, pause). p-0 keeps the inner px-5 rows at
          their original edge-to-edge rhythm inside the bento shell. */}
      <BentoCard
        className="animate-fade-up p-0 sm:p-0"
        data-testid="bento-activity"
        style={{ animationDelay: `${Math.min(8, 8) * 70}ms` }}
      >
        <div className="flex items-center gap-2 border-b border-edge px-5 py-4">
          <Activity className="h-4 w-4 text-secondary" />
          <h2 className="text-sm font-semibold text-primary">Recent Activity</h2>
          <Button
            type="button"
            onClick={() => setPaused((p) => !p)}
            title={paused ? 'Resume auto-refresh' : 'Pause auto-refresh'}
            variant="ghost"
            className="ml-auto rounded-full border border-edge px-2 py-0.5 text-xs text-muted hover:border-edge2 hover:text-primary"
          >
            {paused ? (
              <Play className="h-3 w-3" />
            ) : (
              <>
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                auto-refresh 30s
              </>
            )}
            {paused && <span className="text-amber-700 dark:text-amber-400">paused</span>}
          </Button>
        </div>
        <div className="divide-y divide-edge/60">
          {audit.isLoading &&
            Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3 px-5 py-3">
                <div className="h-3 w-36 animate-pulse rounded bg-elevated" />
                <div className="h-3 w-24 animate-pulse rounded bg-elevated" />
                <div className="h-3 w-32 animate-pulse rounded bg-elevated" />
              </div>
            ))}
          {(audit.data?.items ?? []).map((e, i) => (
            <div
              key={e.id}
              className="animate-list-in flex flex-col gap-1 px-5 py-3 text-sm sm:flex-row sm:items-center sm:gap-3"
              style={{ animationDelay: `${Math.min(i, 8) * 35}ms` }}
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="shrink-0 text-xs text-muted">{formatDate(e.created_at)}</span>
                <span className="min-w-0 truncate text-secondary">
                  {e.actor_name ?? 'system'}
                </span>
              </div>
              <div className="flex min-w-0 items-center gap-3">
                <span
                  title={e.action}
                  className={cn(
                    'shrink-0 rounded px-2 py-0.5 font-mono text-xs',
                    e.action.includes('DELETE') || e.action.includes('DISABLE')
                      ? 'bg-red-500/15 text-red-700 dark:text-red-400'
                      : 'bg-elevated text-secondary',
                  )}
                >
                  {e.action}
                </span>
                <span className="min-w-0 truncate text-xs text-muted">
                  {e.target_type} ·{' '}
                  <span className="font-mono text-accent" title={e.target_id}>{e.target_id}</span>
                </span>
              </div>
            </div>
          ))}
          {audit.isError &&
            (audit.error instanceof ApiError && audit.error.status === 403 ? (
              <div role="alert" className="px-5 py-4 text-center">
                <p className="text-sm font-semibold text-primary">Recent activity isn&apos;t available to your role</p>
                <p className="mt-1 text-xs text-muted">
                  You don&apos;t have permission to view the audit log. Ask an administrator if you need access.
                </p>
              </div>
            ) : (
              <div role="alert" className="px-5 py-6 text-center">
                <p className="text-sm font-semibold text-primary">Couldn&apos;t load recent activity</p>
                <p className="mt-1 text-xs text-muted">
                  {audit.error instanceof Error
                    ? audit.error.message
                    : 'Something went wrong while fetching recent activity.'}
                </p>
                <Button type="button" variant="secondary" size="sm" onClick={() => audit.refetch()} className="mt-3">
                  Retry
                </Button>
              </div>
            ))}
          {!audit.isLoading && !audit.isError && (audit.data?.items ?? []).length === 0 && (
            <div className="px-5 py-4">
              <EmptyState
                icon={Activity}
                title="No recent activity"
                description="No audit entries yet. Asset updates and ticket changes will show up here automatically."
              />
            </div>
          )}
        </div>
      </BentoCard>

      {/* SLA Overdue list (admin): unchanged section, moved below the new rows. */}
      <div className="min-w-0">
        <OverdueTickets />
      </div>

      {newOpen && (
        <Modal title="New Ticket" onClose={() => setNewOpen(false)} preventClose={newTicketPending}>
          <NewTicketForm onDone={() => setNewOpen(false)} onPendingChange={setNewTicketPending} />
        </Modal>
      )}
    </div>
  );
}
