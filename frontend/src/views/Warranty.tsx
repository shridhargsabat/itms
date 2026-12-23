import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Clock, PackageX, Search } from 'lucide-react';
import { getWarrantyAlerts } from '@/api/client';
import type { WarrantyAlert } from '@/api/types';
import { AssetStatusBadge } from '@/components/TicketBadge';
import { Button } from '@/components/Button';
import PageHeader from '@/components/PageHeader';
import EmptyState from '@/components/EmptyState';
import FilterBar from '@/components/FilterBar';
import { cn, formatDateOnly, inputCls } from '@/lib/utils';
import { useClientPagination } from '@/lib/usePagination';
import PaginationFooter from '@/components/PaginationFooter';

function bucket(a: WarrantyAlert): 'expired' | '30' | '60' | '90' {
  const d = a.days_left ?? 999;
  if (d < 0) return 'expired';
  if (d <= 30) return '30';
  if (d <= 60) return '60';
  return '90';
}

const alertsCount = (expired: WarrantyAlert[], expiring: WarrantyAlert[]) =>
  expired.length + expiring.length;

type Tab = 'all' | 'expired' | 'expiring';

const TABS: { id: Tab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'expired', label: 'Expired' },
  { id: 'expiring', label: 'Expiring ≤90d' },
];

/** Visible numeric label + screen-reader text for an urgency bar. */
function urgency(a: WarrantyAlert): { label: string; aria: string } {
  const d = a.days_left;
  if (d == null) return { label: '—', aria: 'Warranty expiry date unknown' };
  if (d < 0) return { label: `${-d}d past`, aria: `Warranty expired ${-d} days ago` };
  return { label: `${d}d left`, aria: `Warranty expires in ${d} days` };
}

const BUCKET_META = {
  expired: { label: 'Expired', icon: PackageX, cls: 'text-red-700 dark:text-red-400', bar: 'bg-red-500/80' },
  '30': { label: 'Expiring ≤ 30 days', icon: AlertTriangle, cls: 'text-red-700 dark:text-red-400', bar: 'bg-red-500/60' },
  '60': { label: 'Expiring ≤ 60 days', icon: Clock, cls: 'text-amber-700 dark:text-amber-400', bar: 'bg-amber-500/70' },
  '90': { label: 'Expiring ≤ 90 days', icon: Clock, cls: 'text-sky-700 dark:text-sky-400', bar: 'bg-sky-500/70' },
} as const;

/** One bucketed group: its items are client-paginated at the shared 20/page
 *  default so every Warranty bucket gets the SAME per-page count + footer. */
function BucketSection({
  meta,
  items,
  onOpen,
}: {
  meta: (typeof BUCKET_META)[keyof typeof BUCKET_META];
  items: WarrantyAlert[];
  onOpen: (tag: string) => void;
}) {
  const { page, pageSize, setPage, setPageSize, pageRows, total } = useClientPagination(items, 20);
  // Search/tab filtering shrinks `items` in place: snap back to page 1 so
  // the footer never points past the last row (reset-on-filter-change).
  useEffect(() => {
    setPage(1);
  }, [total, setPage]);
  return (
    <section>
      <h2 className={`mb-2 flex items-center gap-2 text-sm font-semibold ${meta.cls}`}>
        <meta.icon className="h-4 w-4" /> {meta.label}
        <span className="rounded-full bg-elevated px-2 py-0.5 text-xs text-secondary">{total}</span>
      </h2>
      <div className="overflow-hidden rounded-xl glass-card liquid-glass-panel">
        {pageRows.map((a, i) => {
          const u = urgency(a);
          return (
          <button
            key={a.id}
            type="button"
            onClick={() => onOpen(a.asset_tag)}
            className={`block w-full text-left transition-colors hover:bg-elevated ${
              i > 0 ? 'border-t border-edge/60' : ''
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-accent">{a.asset_tag}</span>
                  <span className="truncate text-sm font-medium text-primary">{a.name}</span>
                  <AssetStatusBadge status={a.status} />
                </div>
                <p className="mt-0.5 text-xs text-muted">
                  Expires {formatDateOnly(a.warranty_expiry)}
                  {a.days_left !== null && (
                    <span className={a.days_left < 0 ? 'text-red-700 dark:text-red-400' : ''}>
                      {' '}
                      · {a.days_left < 0 ? `${-a.days_left}d past` : `${a.days_left}d remaining`}
                    </span>
                  )}
                </p>
              </div>
              <span className="flex shrink-0 items-center gap-2">
                <span className="text-[11px] font-medium tabular-nums text-muted">{u.label}</span>
                <span
                  role="img"
                  aria-label={u.aria}
                  title={u.aria}
                  className="h-1.5 w-24 rounded-full bg-elevated"
                >
                  <span
                    className={`block h-full rounded-full ${meta.bar}`}
                    style={{
                      width:
                        a.days_left != null && a.days_left < 0
                          ? '100%'
                          : `${Math.max(8, ((a.days_left ?? 90) / 90) * 100)}%`,
                    }}
                  />
                </span>
              </span>
            </div>
          </button>
          );
        })}
      </div>
      {total > 0 && (
        <PaginationFooter
          variant="static"
          page={page}
          pageSize={pageSize}
          total={total}
          rowsLength={pageRows.length}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      )}
    </section>
  );
}

/** Failure-as-empty guard (#282): a failed bucket shows its own Retry panel
 *  instead of silently reading as "no alerts" — the surviving bucket's data
 *  still renders below it. */
function BucketError({ title, error, onRetry }: { title: string; error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="rounded-xl glass-card liquid-glass-subcard px-6 py-10 text-center">
      <p className="text-sm font-semibold text-primary">{title}</p>
      <p className="mt-1 text-xs text-muted">
        {error instanceof Error ? error.message : 'Something went wrong while fetching warranty alerts.'}
      </p>
      <Button type="button" variant="secondary" size="sm" onClick={onRetry} className="mt-4">
        Retry
      </Button>
    </div>
  );
}

export default function WarrantyView() {
  const nav = useNavigate();
  const expired = useQuery({ queryKey: ['alerts', 'expired'], queryFn: () => getWarrantyAlerts('expired') });
  const expiring = useQuery({ queryKey: ['alerts', 'expiring'], queryFn: () => getWarrantyAlerts('expiring') });
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<Tab>('all');
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // GL-INV-FE-10: full ARIA tabs keyboard support — roving tabindex with
  // ArrowLeft/ArrowRight (wrapping), Home and End, moving focus + selection.
  const onTabKeyDown = (e: React.KeyboardEvent, index: number) => {
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = TABS.length - 1;
    else return;
    e.preventDefault();
    setTab(TABS[nextIndex].id);
    tabRefs.current[nextIndex]?.focus();
  };

  const loading = expired.isLoading || expiring.isLoading;
  const expiredData = expired.data ?? [];
  const expiringData = expiring.data ?? [];
  const q = search.trim().toLowerCase();
  const matches = (a: WarrantyAlert) =>
    q === '' || a.asset_tag.toLowerCase().includes(q) || a.name.toLowerCase().includes(q);
  // Expiring bucket is based on days_left; expired list = scope=expired.
  const groups = (['expired', '30', '60', '90'] as const)
    .filter((k) => tab === 'all' || (tab === 'expired' ? k === 'expired' : k !== 'expired'))
    .map((k) => ({
      key: k,
      meta: BUCKET_META[k],
      items: (k === 'expired' ? expiredData : expiringData.filter((a) => bucket(a) === k)).filter(matches),
    }))
    .filter((g) => g.items.length > 0);

  const hasAlerts = expiredData.length + expiringData.length > 0;
  // A bucket failure is only "visible" when its tab slice is on screen;
  // while one is showing, the empty state must not claim there are no alerts.
  const expiredVisible = tab !== 'expiring';
  const expiringVisible = tab !== 'expired';
  const hasBucketError =
    (expiredVisible && expired.isError) || (expiringVisible && expiring.isError);

  const open = (tag: string) => nav(`/assets?search=${encodeURIComponent(tag)}`);

  return (
    <div className="glass-refined space-y-6">
      <PageHeader
        title="Warranty Alerts"
        description={`${expiredData.length + expiringData.length} asset${alertsCount(expiredData, expiringData) === 1 ? '' : 's'} with a warranty expiring in the next 90 days (or already expired).`}
        className="mb-0"
        actions={
          <Button
            type="button"
            onClick={() => nav('/assets')}
            variant="secondary"
            size="sm"
            className="border-edge px-3 text-sm"
            leftIcon={<CheckCircle2 className="h-4 w-4" />}
          >
            Open Assets
          </Button>
        }
      />

      {loading ? (
        <p className="py-10 text-center text-sm text-muted">Loading warranty alerts…</p>
      ) : (
        <>
          <FilterBar>
            {/* M9: search landmark — Enter submits (filter is live), no reload. */}
            <form role="search" onSubmit={(e) => e.preventDefault()} className="relative min-w-0 flex-1 basis-full sm:basis-56">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted" />
              <input name="search"
                type="search"
                inputMode="search"
                aria-label="Search warranty alerts"
                placeholder="Search asset tag or name…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className={cn(inputCls, 'pl-9')}
              />
            </form>
            <div role="tablist" aria-label="Warranty views" className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              {TABS.map((t, i) => (
                <button
                  key={t.id}
                  ref={(el) => { tabRefs.current[i] = el; }}
                  type="button"
                  role="tab"
                  id={`warranty-tab-${t.id}`}
                  aria-selected={tab === t.id}
                  aria-controls={`warranty-panel-${t.id}`}
                  tabIndex={tab === t.id ? 0 : -1}
                  onClick={() => setTab(t.id)}
                  onKeyDown={(e) => onTabKeyDown(e, i)}
                  className={cn(
                    'flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap transition',
                    tab === t.id ? 'bg-elevated text-primary' : 'text-secondary hover:text-primary',
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </FilterBar>

          <div
            role="tabpanel"
            id={`warranty-panel-${tab}`}
            aria-labelledby={`warranty-tab-${tab}`}
            tabIndex={0}
            className="space-y-6"
          >
          {expiredVisible && expired.isError && (
            <BucketError
              title="Couldn't load expired warranty alerts"
              error={expired.error}
              onRetry={() => expired.refetch()}
            />
          )}
          {expiringVisible && expiring.isError && (
            <BucketError
              title="Couldn't load expiring warranty alerts"
              error={expiring.error}
              onRetry={() => expiring.refetch()}
            />
          )}

          {groups.length === 0 ? (
            hasBucketError ? null : hasAlerts ? (
              <EmptyState
                icon={Search}
                title="No matching warranty alerts"
                description="No alerts match the current search or tab. Clear the search to see everything."
              />
            ) : (
              <EmptyState
                icon={CheckCircle2}
                title="No warranty alerts right now"
                description="Everything has ≥ 90 days of warranty (or none recorded)."
              />
            )
          ) : (
            <div className="space-y-6">
              {groups.map(({ key, meta, items }) => (
                <BucketSection key={key} meta={meta} items={items} onOpen={open} />
              ))}
            </div>
          )}
          </div>
        </>
      )}
    </div>
  );
}
