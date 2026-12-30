import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, LayoutDashboard } from 'lucide-react';
import { getDashboardMetrics, getInsightsOverview } from '@/api/client';
import type { InsightsOverviewResponse } from '@/api/types';
import { formatEnum } from '@/lib/formatEnum';
import { AnimatedNumber, PageReveal, Pressable, Reveal, Stagger } from '@/motion';
import { Bars, Columns, Donut, Lines } from '@/opus/charts';
import { money, compact } from '@/opus/money';
import { Choice, OpusEmptyState } from '@/opus/ui';

/**
 * Opus Dashboard at `/analytics` (F2, #448): the prototype Dashboard layout
 * over GET /api/v1/insights/overview?days=7|28 (staff tier) plus
 * GET /dashboard/metrics for the headline figures the overview doesn't
 * carry. Every number is a real API field — deviations from the prototype
 * where the backend has no equivalent:
 *  - "Typical time to solve" (no median-resolution endpoint) → the metrics
 *    high-priority count, labelled with its all-statuses scope.
 *  - Software-cost note "on unused seats" (no saving basis in overview) →
 *    the department count; unused-seat savings live on Today.
 *  - Commitments "overdue replacement" sentence (no overdue split in the
 *    commitments payload) → dropped.
 *  - Warranty sub counts devices WITH warranty dates — the backend buckets
 *    exclude null expiries, so the donut total is not all devices.
 */

const PERIODS = { 'Last 7 days': 7, 'Last 28 days': 28 } as const;
type Period = keyof typeof PERIODS;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Integer KPI counts render exactly as the API value stringifies (no
// grouping drift once AnimatedNumber counts).
const intFormat = (n: number): string => String(n);

const shortFmt = new Intl.DateTimeFormat('en-GB', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const monthFmt = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' });
const fmtShort = (isoDate: string) => shortFmt.format(new Date(`${isoDate}T00:00:00Z`));
const fmtMonth = (yyyyMm: string) => monthFmt.format(new Date(`${yyyyMm}-01T00:00:00Z`));

function ChartCard({
  title,
  sub,
  className = '',
  children,
}: {
  title: string;
  sub?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    // Reveal as the card section itself (keeps the .wide/.full grid
    // placement): the card reveals on scroll; the chart inside keeps its
    // C2 draw/grow bindings (<=6 paths, --mo-data token) once per mount.
    <Reveal as="section" className={`op-chart-card ${className}`}>
      <h2>{title}</h2>
      {sub && <p>{sub}</p>}
      {children}
    </Reveal>
  );
}

// ONE hero for every branch (pending / error / success): rendered at the
// same position with the same component type, so React keeps the
// PageReveal DOM node mounted across pending→success and its CSS entrance
// plays only on the shell's first mount — never replayed when data lands.
// The success-only "See reports" tool joins the mounted header as a plain
// child addition (no remount).
function PageHead({
  period,
  onPeriod,
  onSeeReports,
}: {
  period: Period;
  onPeriod: (p: Period) => void;
  onSeeReports?: () => void;
}) {
  return (
    <PageReveal as="header" className="op-page-head">
      <h1>Dashboard</h1>
      <div className={onSeeReports ? 'op-head-tools op-dash-tools' : 'op-head-tools'}>
        <Choice
          label="Ticket period"
          options={Object.keys(PERIODS) as Period[]}
          value={period}
          onChange={onPeriod}
        />
        {onSeeReports && (
          <button type="button" className="op-btn" onClick={onSeeReports}>
            See reports
            <ArrowRight className="h-[1.15em] w-[1.15em]" aria-hidden="true" />
          </button>
        )}
      </div>
    </PageReveal>
  );
}

export default function OpusDashboard() {
  const navigate = useNavigate();
  const [period, setPeriod] = useState<Period>('Last 28 days');
  const days = PERIODS[period];

  const overview = useQuery({
    queryKey: ['insights-overview', days],
    queryFn: () => getInsightsOverview(days),
    placeholderData: (prev) => prev,
  });
  const metrics = useQuery({ queryKey: ['dashboard-metrics'], queryFn: getDashboardMetrics });

  if (overview.isPending || metrics.isPending) {
    return (
      <div role="status" aria-label="Loading dashboard">
        <PageHead period={period} onPeriod={setPeriod} />
        <p className="op-quiet">Loading the dashboard…</p>
      </div>
    );
  }

  if (overview.isError || metrics.isError) {
    return (
      <div>
        <PageHead period={period} onPeriod={setPeriod} />
        <div className="op-alert" role="alert" style={{ margin: '0 0 16px' }}>
          <span>Dashboard couldn’t load. Check your connection and try again.</span>
          <button
            type="button"
            className="op-btn"
            onClick={() => {
              void overview.refetch();
              void metrics.refetch();
            }}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const data: InsightsOverviewResponse = overview.data;
  const m = metrics.data;
  const openedTotal = data.tickets_daily.reduce((a, d) => a + d.opened, 0);
  const solvedTotal = data.tickets_daily.reduce((a, d) => a + d.solved, 0);
  const warrantyTotal = data.warranty_cover.covered + data.warranty_cover.ending_soon + data.warranty_cover.expired;
  const commitmentsTotal = data.commitments.reduce((a, c) => a + c.total, 0);
  const softwareTotal = data.software_by_department.reduce((a, d) => a + d.yearly_cost, 0);
  const assignedOpen = data.open_by_agent.reduce((a, r) => a + r.count, 0);
  // Devices in service: the backend's shared definition (ASSIGNED only —
  // IN_STOCK shelf stock, MAINTENANCE and RETIRED excluded). The bucket
  // fallback encodes the identical definition for payloads cached before
  // the field existed.
  const devicesInService =
    m.devices_in_service ??
    m.assets_by_status.filter((b) => b.key === 'ASSIGNED').reduce((a, b) => a + b.count, 0);

  const figures: Array<{ label: string; value: number; format: (n: number) => string; note: string; to: string }> = [
    { label: 'Open tickets', value: m.open_tickets, format: intFormat, note: `${m.overdue_tickets} overdue now`, to: '/tickets' },
    { label: 'Tickets solved', value: solvedTotal, format: intFormat, note: `${openedTotal} opened`, to: '/tickets' },
    {
      label: 'High-priority tickets',
      value: m.high_priority_count,
      format: intFormat,
      note: 'across all statuses',
      to: '/tickets?priority=HIGH',
    },
    {
      label: 'Devices in service',
      value: devicesInService,
      format: intFormat,
      note: `${data.warranty_cover.expired} out of cover`,
      to: '/assets',
    },
    {
      label: 'Software cost',
      value: softwareTotal,
      format: (n) => money(n),
      note: `${plural(data.software_by_department.length, 'department')} spending`,
      to: '/licenses',
    },
  ];

  const isEmpty =
    data.tickets_daily.length === 0 &&
    data.tickets_by_type.length === 0 &&
    data.open_by_agent.length === 0 &&
    data.software_by_department.length === 0 &&
    commitmentsTotal === 0 &&
    warrantyTotal === 0;

  return (
    <div>
      {/* No key tied to period anywhere below: changing the period refetches
          with placeholderData and keeps these nodes, so the page entrance
          (PageReveal/Stagger/Reveal) never replays (plan B5 rule 6). The
          Choice pill glide is wired inside Choice (useSlidingIndicator). */}
      <PageHead period={period} onPeriod={setPeriod} onSeeReports={() => navigate('/reports')} />

      {isEmpty ? (
        <OpusEmptyState icon={LayoutDashboard} title="No dashboard data yet" description="Tickets, devices and software costs will appear here once there is activity." />
      ) : (
        <>
          <Stagger as="div" className="op-figures">
            {figures.map((f) => (
              <Pressable key={f.label} lift onClick={() => navigate(f.to)}>
                <span>{f.label}</span>
                <strong>
                  <AnimatedNumber value={f.value} format={f.format} />
                </strong>
                <small>{f.note}</small>
              </Pressable>
            ))}
          </Stagger>

          <div className="op-chart-grid">
            <ChartCard
              className="wide"
              title="Tickets opened and solved"
              sub={`Each day, ${period.toLowerCase()}`}
            >
              <Lines
                height={230}
                title="Tickets opened and solved per day"
                labels={data.tickets_daily.map((d) => fmtShort(d.date))}
                series={[
                  { name: 'Opened', values: data.tickets_daily.map((d) => d.opened) },
                  { name: 'Solved', values: data.tickets_daily.map((d) => d.solved) },
                ]}
              />
            </ChartCard>

            <ChartCard title="Warranty cover" sub={`${plural(warrantyTotal, 'device')} with warranty dates`}>
              {/* R23/D26: "Out of cover" stays danger red on purpose (audit #25 —
                  the worst state must look the worst, not chart teal --op-s3);
                  pinned in OpusDashboard.test.tsx. Legend swatch uses the same
                  colour value, so slice and legend always match. */}
              <Donut
                word="covered"
                parts={[
                  { name: 'Covered', value: data.warranty_cover.covered, color: 'var(--op-s1)' },
                  { name: 'Ends within 90 days', value: data.warranty_cover.ending_soon, color: 'var(--op-s2)' },
                  { name: 'Out of cover', value: data.warranty_cover.expired, color: 'var(--op-bad)' },
                ]}
              />
            </ChartCard>

            <ChartCard title="What people ask about" sub={`New tickets, ${period.toLowerCase()}`}>
              {data.tickets_by_type.length > 0 ? (
                <Bars
                  rows={data.tickets_by_type.map((t) => ({
                    key: t.key,
                    label: formatEnum(t.key),
                    value: t.count,
                    show: String(t.count),
                  }))}
                />
              ) : (
                <p className="op-quiet">No new tickets in this period.</p>
              )}
            </ChartCard>

            <ChartCard
              title="Open tickets by agent"
              sub={assignedOpen > 0 ? `${plural(assignedOpen, 'open ticket')} assigned` : 'No open tickets assigned yet'}
            >
              {data.open_by_agent.length > 0 ? (
                <Bars
                  rows={data.open_by_agent.map((a) => ({
                    key: a.agent_id,
                    label: a.name,
                    value: a.count,
                    show: String(a.count),
                    onClick: () => navigate('/tickets'),
                  }))}
                />
              ) : (
                <p className="op-quiet">No assigned open tickets.</p>
              )}
            </ChartCard>

            <ChartCard title="Software cost by department" sub="Assigned seats, per year">
              {data.software_by_department.length > 0 ? (
                <Bars
                  rows={data.software_by_department.map((d) => ({
                    key: d.department || 'none',
                    label: d.department || 'No department',
                    value: d.yearly_cost,
                    show: money(d.yearly_cost),
                  }))}
                />
              ) : (
                <p className="op-quiet">No assigned software costs yet.</p>
              )}
            </ChartCard>

            <ChartCard
              className="full"
              title={`${money(commitmentsTotal)} to plan for over 12 months`}
              sub="License renewals and devices due for replacement."
            >
              <Columns
                label="Costs by month"
                format={compact}
                emptyMessage="Nothing to plan for in the next 12 months yet."
                items={data.commitments.map((c) => ({
                  label: fmtMonth(c.month),
                  value: c.total,
                  note: `Devices ${money(c.devices)}, renewals ${money(c.software)}`,
                }))}
              />
            </ChartCard>
          </div>
        </>
      )}
    </div>
  );
}
