import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Clock, PackageX, Search } from 'lucide-react';
import { getWarrantyAlerts } from '@/api/client';
import type { WarrantyAlert } from '@/api/types';
import { useClientPagination } from '@/lib/usePagination';
import { formatDateOnly } from '@/lib/utils';

function bucket(a: WarrantyAlert): 'expired' | '30' | '60' | '90' {
  const d = a.days_left ?? 999;
  if (d < 0) return 'expired';
  if (d <= 30) return '30';
  if (d <= 60) return '60';
  return '90';
}

type Tab = 'all' | 'expired' | 'expiring';
const TABS: { id: Tab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'expired', label: 'Expired' },
  { id: 'expiring', label: 'Expiring ≤90d' },
];

function urgency(a: WarrantyAlert): { label: string; aria: string } {
  const d = a.days_left;
  if (d == null) return { label: '—', aria: 'Warranty expiry date unknown' };
  if (d < 0) return { label: `${-d}d past`, aria: `Warranty expired ${-d} days ago` };
  return { label: `${d}d left`, aria: `Warranty expires in ${d} days` };
}

const BUCKET_META = {
  expired: { label: 'Expired', icon: PackageX, pill: 'bad' },
  '30': { label: 'Expiring ≤ 30 days', icon: AlertTriangle, pill: 'bad' },
  '60': { label: 'Expiring ≤ 60 days', icon: Clock, pill: 'risk' },
  '90': { label: 'Expiring ≤ 90 days', icon: Clock, pill: 'risk' },
} as const;

/** One bucketed group, client-paginated at 20/page (glass parity). */
function BucketSection({
  meta, items, onOpen,
}: {
  meta: (typeof BUCKET_META)[keyof typeof BUCKET_META];
  items: WarrantyAlert[];
  onOpen: (tag: string) => void;
}) {
  const { page, setPage, pageRows, total } = useClientPagination(items, 20);
  const pages = Math.max(1, Math.ceil(total / 20));
  // Search/tab filtering shrinks `items` in place: snap back to page 1.
  useEffect(() => { setPage(1); }, [total, setPage]);
  const Icon = meta.icon;
  return (
    <section aria-label={meta.label}>
      <h2 style={{ fontSize: 14, fontWeight: 650, display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, color: 'var(--calm-ink)' }}>
        <Icon className="h-4 w-4" aria-hidden="true" /> {meta.label}
        <span className="calm-pill neutral">{total}</span>
      </h2>
      <div className="calm-panel" style={{ padding: '2px 14px' }}>
        {pageRows.map((a) => {
          const u = urgency(a);
          return (
            <button
              key={a.id}
              type="button"
              className="calm-rowline"
              onClick={() => onOpen(a.asset_tag)}
              aria-label={`Open asset ${a.asset_tag}`}
            >
              <span style={{ minWidth: 0, flex: 1 }}>
                <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="calm-tag">{a.asset_tag}</span>
                  <span className="t">{a.name}</span>
                  <span className="calm-pill neutral">{a.status.replace(/_/g, ' ')}</span>
                </span>
                <span className="s" style={{ display: 'block', marginTop: 2 }}>
                  Expires {formatDateOnly(a.warranty_expiry)}
                  {a.days_left !== null && (
                    <span style={a.days_left < 0 ? { color: 'var(--calm-bad)', fontWeight: 600 } : undefined}>
                      {' '}· {a.days_left < 0 ? `${-a.days_left}d past` : `${a.days_left}d remaining`}
                    </span>
                  )}
                </span>
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                <span className={`calm-pill ${meta.pill}`}>{u.label}</span>
                <span role="img" aria-label={u.aria} title={u.aria} className="calm-bar" style={{ width: 72, display: 'inline-block' }}>
                  <i style={{ width: a.days_left != null && a.days_left < 0 ? '100%' : `${Math.max(8, ((a.days_left ?? 90) / 90) * 100)}%` }} />
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {total > 20 && (
        <div className="calm-pager" style={{ border: '1px solid var(--calm-line)', borderRadius: 'var(--calm-radius-panel)', marginTop: 8 }}>
          <span>{total} alerts · page {page} of {pages}</span>
          <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
            <button type="button" className="calm-pgb" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
            <button type="button" className="calm-pgb" disabled={page >= pages} onClick={() => setPage((p) => Math.min(pages, p + 1))}>Next</button>
          </span>
        </div>
      )}
    </section>
  );
}

/** Failure-as-empty guard (#282): a failed bucket shows its own Retry panel. */
function BucketError({ title, error, onRetry }: { title: string; error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="calm-panel calm-empty">
      <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>{title}</p>
      <p style={{ margin: '6px 0 12px' }}>
        {error instanceof Error ? error.message : 'Something went wrong while fetching warranty alerts.'}
      </p>
      <button type="button" className="calm-btn" onClick={onRetry}>Retry</button>
    </div>
  );
}

export default function CalmWarranty() {
  const nav = useNavigate();
  const expired = useQuery({ queryKey: ['alerts', 'expired'], queryFn: () => getWarrantyAlerts('expired') });
  const expiring = useQuery({ queryKey: ['alerts', 'expiring'], queryFn: () => getWarrantyAlerts('expiring') });
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<Tab>('all');
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Debounce the free-text filter (~300ms) before it re-renders buckets.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim().toLowerCase()), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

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
  const matches = (a: WarrantyAlert) =>
    search === '' || a.asset_tag.toLowerCase().includes(search) || a.name.toLowerCase().includes(search);
  const groups = (['expired', '30', '60', '90'] as const)
    .filter((k) => tab === 'all' || (tab === 'expired' ? k === 'expired' : k !== 'expired'))
    .map((k) => ({
      key: k,
      meta: BUCKET_META[k],
      items: (k === 'expired' ? expiredData : expiringData.filter((a) => bucket(a) === k)).filter(matches),
    }))
    .filter((g) => g.items.length > 0);

  const totalAlerts = expiredData.length + expiringData.length;
  const expiredVisible = tab !== 'expiring';
  const expiringVisible = tab !== 'expired';
  const hasBucketError = (expiredVisible && expired.isError) || (expiringVisible && expiring.isError);

  const open = (tag: string) => nav(`/assets?search=${encodeURIComponent(tag)}`);

  return (
    <div>
      <div className="calm-top">
        <div>
          <h1>Warranty Alerts</h1>
          <p>{totalAlerts} asset{totalAlerts === 1 ? '' : 's'} with a warranty expiring in the next 90 days (or already expired).</p>
        </div>
        <span style={{ marginLeft: 'auto' }}>
          <button type="button" className="calm-btn" onClick={() => nav('/assets')}>
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Open Assets
          </button>
        </span>
      </div>

      {loading ? (
        <div style={{ display: 'grid', gap: 10 }} aria-label="Loading warranty alerts">
          {[0, 1, 2].map((i) => <div key={i} className="calm-skel" style={{ width: '70%' }} />)}
        </div>
      ) : (
        <>
          <div className="calm-filters">
            <form role="search" onSubmit={(e) => { e.preventDefault(); setSearch(searchInput.trim().toLowerCase()); }} className="calm-fsearch">
              <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
              <input
                type="search" inputMode="search" aria-label="Search warranty alerts"
                placeholder="Search asset tag or name…" value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </form>
            <div role="tablist" aria-label="Warranty views" className="calm-tabs">
              {TABS.map((t, i) => (
                <button
                  key={t.id}
                  ref={(el) => { tabRefs.current[i] = el; }}
                  type="button"
                  role="tab"
                  id={`calm-warranty-tab-${t.id}`}
                  aria-selected={tab === t.id}
                  aria-controls={`calm-warranty-panel-${t.id}`}
                  tabIndex={tab === t.id ? 0 : -1}
                  className={`calm-chip${tab === t.id ? ' on' : ''}`}
                  onClick={() => setTab(t.id)}
                  onKeyDown={(e) => onTabKeyDown(e, i)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div
            role="tabpanel"
            id={`calm-warranty-panel-${tab}`}
            aria-labelledby={`calm-warranty-tab-${tab}`}
            tabIndex={0}
            style={{ display: 'grid', gap: 24 }}
          >
            {expiredVisible && expired.isError && (
              <BucketError title="Couldn't load expired warranty alerts" error={expired.error} onRetry={() => void expired.refetch()} />
            )}
            {expiringVisible && expiring.isError && (
              <BucketError title="Couldn't load expiring warranty alerts" error={expiring.error} onRetry={() => void expiring.refetch()} />
            )}

            {groups.length === 0 ? (
              hasBucketError ? null : totalAlerts > 0 ? (
                <div className="calm-panel calm-empty">
                  <Search className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
                  <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>No matching warranty alerts</p>
                  <p style={{ margin: '6px 0 12px' }}>No alerts match the current search or tab. Clear the search to see everything.</p>
                  <button type="button" className="calm-btn" onClick={() => setSearchInput('')}>Clear search</button>
                </div>
              ) : (
                <div className="calm-panel calm-empty">
                  <CheckCircle2 className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
                  <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>No warranty alerts right now</p>
                  <p style={{ margin: '6px 0 12px' }}>Everything has ≥ 90 days of warranty (or none recorded).</p>
                </div>
              )
            ) : (
              groups.map(({ key, meta, items }) => (
                <BucketSection key={key} meta={meta} items={items} onOpen={open} />
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}
