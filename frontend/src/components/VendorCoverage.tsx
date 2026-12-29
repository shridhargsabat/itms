import { useId, type CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiError, getVendorCoverage } from '@/api/client';
import { Button } from '@/components/Button';
import { GrowBar } from '@/motion';
import { cn, formatDateOnly } from '@/lib/utils';

/**
 * Shared derived vendor-coverage view (GET /vendors/{id}/coverage) for every
 * design family — Masters renders this inline in the vendor's expanded pane
 * in glass, Calm, Console, Neu and Opus instead of triplicating the breakdown.
 * `variant` only swaps surface/text classes (same pattern as RolesManager);
 * the query, stats and derivation footnote are identical everywhere.
 *
 * There is no stored vendor→category/location/department link: every number
 * is derived from the vendor's current assets (department via the asset
 * assignee's `users.department`), so Unassigned rows are first-class and
 * the footnote says so where the counts render.
 */
export type VendorCoverageVariant = 'glass' | 'calm' | 'console' | 'neu' | 'opus';

interface VariantCls {
  wrap: string;
  wrapStyle?: CSSProperties;
  title: string;
  titleStyle?: CSSProperties;
  muted: string;
  mutedStyle?: CSSProperties;
  alert: string;
  skel: string;
  dt: string;
  dtStyle?: CSSProperties;
  dd: string;
  ddStyle?: CSSProperties;
  rowLabel: string;
  rowLabelStyle?: CSSProperties;
  count: string;
  countStyle?: CSSProperties;
  track: string;
  trackStyle?: CSSProperties;
  fillStyle?: CSSProperties;
}

const VARIANT_CLS: Record<VendorCoverageVariant, VariantCls> = {
  glass: {
    wrap: 'space-y-4 border-t border-edge px-4 py-4',
    title: 'text-[11px] font-semibold uppercase tracking-wide text-secondary',
    muted: 'text-[11px] text-muted',
    alert:
      'rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-center text-sm text-red-700 dark:text-red-400',
    skel: 'h-4 animate-pulse rounded bg-elevated/60',
    dt: 'text-[11px] uppercase tracking-wide text-muted',
    dd: 'text-sm font-medium text-primary',
    rowLabel: 'min-w-0 flex-1 truncate text-xs text-primary',
    count: 'shrink-0 text-right text-xs font-medium tabular-nums text-primary',
    track: 'h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-elevated/70 sm:w-28',
    fillStyle: { background: 'var(--t-accent)' },
  },
  calm: {
    wrap: '',
    wrapStyle: { borderTop: '1px solid var(--calm-line)', padding: '12px 16px' },
    title: '',
    titleStyle: { fontSize: 11, fontWeight: 650, color: 'var(--calm-ink)' },
    muted: 'calm-mut',
    mutedStyle: { fontSize: 11 },
    alert: 'calm-alert',
    skel: 'calm-skel',
    dt: '',
    dtStyle: { fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--calm-muted)' },
    dd: '',
    ddStyle: { fontSize: 14, fontWeight: 600, color: 'var(--calm-ink)' },
    rowLabel: '',
    rowLabelStyle: { minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, color: 'var(--calm-body)' },
    count: '',
    countStyle: { flexShrink: 0, textAlign: 'right', fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: 'var(--calm-ink)' },
    track: '',
    trackStyle: { height: 6, width: 80, flexShrink: 0, overflow: 'hidden', borderRadius: 99, background: 'var(--calm-line-soft)' },
    fillStyle: { background: 'var(--calm-accent)' },
  },
  console: {
    wrap: '',
    wrapStyle: { borderTop: '1px solid var(--con-line)', padding: '12px 16px' },
    title: '',
    titleStyle: { fontSize: 11, fontWeight: 650, color: 'var(--con-ink)' },
    muted: 'con-mut',
    mutedStyle: { fontSize: 11 },
    alert: 'con-alert',
    skel: 'con-skel',
    dt: '',
    dtStyle: { fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--con-muted)' },
    dd: '',
    ddStyle: { fontSize: 14, fontWeight: 600, color: 'var(--con-ink)' },
    rowLabel: '',
    rowLabelStyle: { minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, color: 'var(--con-body)' },
    count: '',
    countStyle: { flexShrink: 0, textAlign: 'right', fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: 'var(--con-ink)' },
    track: '',
    trackStyle: { height: 6, width: 80, flexShrink: 0, overflow: 'hidden', borderRadius: 4, background: '#1e2a38' },
    fillStyle: { background: 'var(--con-accent)' },
  },
  neu: {
    wrap: '',
    wrapStyle: { borderTop: '1px solid var(--neu-line)', padding: '12px 16px' },
    title: '',
    titleStyle: { fontSize: 11, fontWeight: 650, color: 'var(--neu-ink)' },
    muted: 'neu-mut',
    mutedStyle: { fontSize: 11 },
    alert: 'neu-alert',
    skel: 'neu-skel',
    dt: '',
    dtStyle: { fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--neu-muted)' },
    dd: '',
    ddStyle: { fontSize: 14, fontWeight: 600, color: 'var(--neu-ink)' },
    rowLabel: '',
    rowLabelStyle: { minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, color: 'var(--neu-body)' },
    count: '',
    countStyle: { flexShrink: 0, textAlign: 'right', fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: 'var(--neu-ink)' },
    track: '',
    trackStyle: { height: 6, width: 80, flexShrink: 0, overflow: 'hidden', borderRadius: 99, background: 'var(--neu-line-soft)' },
    fillStyle: { background: 'var(--neu-accent)' },
  },
  opus: {
    wrap: '',
    wrapStyle: { borderTop: '1px solid var(--op-line)', padding: '12px 16px', minWidth: 0, boxSizing: 'border-box' },
    title: '',
    titleStyle: { fontSize: 11, fontWeight: 650, color: 'var(--op-ink)' },
    muted: 'op-quiet',
    mutedStyle: { fontSize: 11 },
    alert: 'op-mst-alert',
    skel: 'op-mst-skel',
    dt: '',
    dtStyle: { fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--op-soft)' },
    dd: '',
    ddStyle: { fontSize: 14, fontWeight: 600, color: 'var(--op-ink)' },
    rowLabel: '',
    rowLabelStyle: { minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, color: 'var(--op-ink)' },
    count: '',
    countStyle: { flexShrink: 0, textAlign: 'right', fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: 'var(--op-ink)' },
    track: '',
    trackStyle: { height: 6, width: 80, flexShrink: 0, overflow: 'hidden', borderRadius: 99, background: 'var(--op-track)' },
    fillStyle: { background: 'var(--op-data)' },
  },
};

interface BucketRow {
  key: string;
  label: string;
  count: number;
}

function Breakdown({
  title,
  headingId,
  rows,
  cls,
}: {
  title: string;
  headingId: string;
  rows: BucketRow[];
  cls: VariantCls;
}) {
  const max = rows.reduce((m, r) => Math.max(m, r.count), 0);
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} className={cls.title} style={cls.titleStyle}>
        {title}
      </h3>
      {rows.length === 0 ? (
        <p className={cls.muted} style={cls.mutedStyle}>
          No assets linked to this vendor yet.
        </p>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {rows.map((r, i) => (
            <li key={r.key} className="flex items-center gap-2">
              <span className={cls.rowLabel} style={cls.rowLabelStyle} title={r.label}>
                {r.label}
              </span>
              <span aria-hidden="true" className={cls.track} style={cls.trackStyle}>
                <GrowBar
                  ratio={max > 0 ? r.count / max : 0}
                  index={i}
                  className="block h-full rounded-full"
                  style={cls.fillStyle}
                />
              </span>
              <span className={cls.count} style={cls.countStyle}>
                {r.count}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function VendorCoverage({
  vendorId,
  variant = 'glass',
}: {
  vendorId: string;
  variant?: VendorCoverageVariant;
}) {
  const cls = VARIANT_CLS[variant];
  const uid = useId().replace(/:/g, '');
  const coverage = useQuery({
    queryKey: ['vendor-coverage', vendorId],
    queryFn: () => getVendorCoverage(vendorId),
    staleTime: 30_000,
  });

  if (coverage.isLoading) {
    return (
      <div role="status" aria-label="Loading vendor coverage" className={cls.wrap} style={cls.wrapStyle}>
        <span className="sr-only">Loading vendor coverage…</span>
        <div className="space-y-2" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className={cls.skel} />
          ))}
        </div>
      </div>
    );
  }

  if (coverage.isError) {
    const notFound = coverage.error instanceof ApiError && coverage.error.status === 404;
    return (
      <div className={cls.wrap} style={cls.wrapStyle}>
        <div role="alert" className={cn(cls.alert, 'text-center')}>
          <p className="font-semibold">{notFound ? 'Vendor not found' : "Couldn't load vendor coverage"}</p>
          {!notFound && (
            <p className={cn(cls.muted, 'mt-1')}>
              {coverage.error instanceof Error ? coverage.error.message : 'Something went wrong while fetching this data.'}
            </p>
          )}
          {!notFound && (
            <Button type="button" variant="secondary" size="sm" className="mt-4" onClick={() => void coverage.refetch()}>
              Retry
            </Button>
          )}
        </div>
      </div>
    );
  }

  const data = coverage.data;
  if (!data) return null;

  const categoryRows: BucketRow[] = data.by_category.map((b) => ({
    key: b.category,
    label: b.label,
    count: b.count,
  }));
  const locationRows: BucketRow[] = data.by_location.map((b) => ({
    key: b.location_id,
    label: b.label,
    count: b.count,
  }));
  if (data.unassigned_location > 0) {
    locationRows.push({ key: '__unassigned_location', label: 'Unassigned location', count: data.unassigned_location });
  }
  const departmentRows: BucketRow[] = data.by_department.map((b) => ({
    key: b.department,
    label: b.department,
    count: b.count,
  }));
  if (data.unassigned_department > 0) {
    departmentRows.push({
      key: '__unassigned_department',
      label: 'Unassigned (no assignee)',
      count: data.unassigned_department,
    });
  }

  const stats: { label: string; value: string }[] = [
    { label: 'AMC expiry', value: formatDateOnly(data.amc_expiry) },
    { label: 'Assets', value: String(data.total_assets) },
    {
      label: 'Claims',
      value: data.claims_replacement > 0 ? `${data.claims_total} (${data.claims_replacement} replacement)` : String(data.claims_total),
    },
    { label: 'Active tickets', value: String(data.active_tickets) },
  ];

  return (
    <div className={cn(cls.wrap, variant !== 'glass' && 'space-y-4')} style={cls.wrapStyle}>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="min-w-0">
            <dt className={cls.dt} style={cls.dtStyle}>
              {s.label}
            </dt>
            <dd className={cls.dd} style={cls.ddStyle}>
              {s.value}
            </dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-4 sm:grid-cols-3">
        <Breakdown title="Asset Categories" headingId={`${uid}-categories`} rows={categoryRows} cls={cls} />
        <Breakdown title="Locations" headingId={`${uid}-locations`} rows={locationRows} cls={cls} />
        <Breakdown title="Departments" headingId={`${uid}-departments`} rows={departmentRows} cls={cls} />
      </div>

      <p className={cls.muted} style={cls.mutedStyle}>
        Derived from current assets — coverage is not a stored vendor scope. Department = asset assignee’s
        department; assets with no assignee are shown as Unassigned.
      </p>
    </div>
  );
}
