import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, ShieldCheck } from 'lucide-react';
import {
  extendAssetWarranty,
  getCachedUser,
  getWarrantyAlerts,
  listAssets,
} from '@/api/client';
import type { Asset, WarrantyAlert } from '@/api/types';
import { OpusAssetDrawer } from '@/opus/OpusAssets';
import { Badge, Find, OpusEmptyState, OpusPagination, OpusToast, fmtDateGB, plural, useOpusToast } from '@/opus/ui';
import { useClientPagination } from '@/lib/usePagination';
import { staggerProps, useMotionMode, useSlidingIndicator, type MotionMode } from '@/motion';
import { AnimatedList } from '@/motion/AnimatedList';

/**
 * Opus Warranty (F4, #450) — prototype action-led grouping over the real
 * alerts API: This month (within 30 days) / Next three months (31–90 days) / Already out
 * of cover (<0), computed from `days_left`. Glass parity kept reachable:
 * All/Expired/Ending within 90 days tabs (ARIA roving tabs), search,
 * 20-row client pagination, per-scope failure Retry panels, Open Assets.
 *
 * Deviations (stated): glass bucketed 31–60/61–90 separately — Opus
 * collapses them into the prototype's 31–90 group (same rows, coarser
 * grouping); row click opens the asset drawer instead of navigating to
 * /assets?search=<tag> (the ?search= deep link still works there).
 * Owner/site/EOL enrichment comes from a bounded assets window matched by
 * id (alerts API carries only tag/name/status/expiry/days_left); rows
 * beyond the window degrade to tag/name with no replacement note.
 */

type Tab = 'all' | 'expired' | 'expiring';
const TABS: { id: Tab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'expired', label: 'Expired' },
  { id: 'expiring', label: 'Ending within 90 days' },
];

type GroupKey = 'month' | 'quarter' | 'out';
const GROUPS: { key: GroupKey; title: string; sub: string }[] = [
  { key: 'month', title: 'This month', sub: 'Decide now, before cover ends' },
  { key: 'quarter', title: 'Next three months', sub: 'Plan ahead' },
  { key: 'out', title: 'Already out of cover', sub: 'Repairs are at your own cost' },
];

function groupOf(a: WarrantyAlert): GroupKey {
  const d = a.days_left;
  if (d === null) return 'quarter';
  if (d < 0) return 'out';
  if (d <= 30) return 'month';
  return 'quarter';
}

/** Prototype rule: replacement planning wins when EOL is <180 days away. */
function nearEol(asset: Asset | undefined): boolean {
  if (!asset?.expected_eol) return false;
  const d = Math.ceil((new Date(asset.expected_eol).getTime() - Date.now()) / 86_400_000);
  return d < 180;
}

function eolNote(asset: Asset | undefined): string | null {
  if (!asset?.expected_eol) return null;
  const d = Math.ceil((new Date(asset.expected_eol).getTime() - Date.now()) / 86_400_000);
  if (d < 0) return `Due for replacement (${fmtDateGB(asset.expected_eol)})`;
  if (d < 180) return `Due for replacement in ${plural(d, 'day')}`;
  return `Good until ${fmtDateGB(asset.expected_eol)}`;
}

function daysLabel(a: WarrantyAlert): string {
  if (a.days_left === null) return 'expiry unknown';
  if (a.days_left < 0) return `${plural(-a.days_left, 'day')} past`;
  return `${plural(a.days_left, 'day')} left`;
}

interface GroupSectionProps {
  title: string;
  sub: string;
  items: WarrantyAlert[];
  /** Rows already rendered by earlier groups — the entrance cascade is
   *  capped at 12 across ALL groups, not 12 per group. */
  staggerBase: number;
  assetById: Map<string, Asset>;
  isAdmin: boolean;
  extendingId: string | null;
  extendPending: boolean;
  extendErrorById: Map<string, string>;
  onExtend: (a: WarrantyAlert) => void;
  onOpen: (a: WarrantyAlert) => void;
}

function GroupSection({ title, sub, items, staggerBase, assetById, isAdmin, extendingId, extendPending, extendErrorById, onExtend, onOpen }: GroupSectionProps) {
  const { page, setPage, pageRows, total } = useClientPagination(items, 20);
  const pageCount = Math.max(1, Math.ceil(total / 20));
  useEffect(() => {
    setPage(1);
  }, [total, setPage]);

  return (
    <section className="op-warr-group" aria-label={title}>
      <header className="op-warr-group-head">
        <h2>{title} <small>{total}</small></h2>
        <p>{sub}</p>
      </header>
      {pageRows.length === 0 ? (
        <ul className="op-warr-rows">
          <li className="op-quiet">Nothing here.</li>
        </ul>
      ) : (
        // AnimatedList is the in-flow exit primitive: an extended cover
        // drops the row out of the alerts buckets on refetch and the row
        // leaves via its exit animation in place. Nothing here moves
        // focus — when the focused Extend button unmounts, focus falls
        // back to <body> instead of being stolen. The entrance cascade
        // rides staggerProps on the row wrapper with a global index
        // (staggerBase + i) so all groups share the 12-item cap, and
        // keyed rows keep their DOM node across background refetches,
        // so entrances never replay.
        <AnimatedList
          as="ul"
          className="op-warr-rows"
          items={pageRows}
          getKey={(a) => a.id}
          renderItem={(a, i) => {
            const asset = assetById.get(a.id);
            const old = nearEol(asset);
            const note = eolNote(asset);
            const extending = extendingId === a.id;
            const extendErr = extendErrorById.get(a.id);
            return (
              <div className="op-warr-row-wrap" {...staggerProps(staggerBase + i)}>
                <div className="op-warr-row">
                <button type="button" className="op-warr-main" onClick={() => onOpen(a)} aria-label={`${a.name}, ${a.asset_tag}`}>
                  <b>{a.name}</b>
                  <small>
                    {a.asset_tag}
                    {asset?.assigned_user_name ? ` · ${asset.assigned_user_name}` : asset?.location_name ? ` · ${asset.location_name}` : ''}
                  </small>
                </button>
                <span className="op-warr-exp">
                  {a.days_left !== null && a.days_left < 0 ? 'Ended' : 'Ends'} {fmtDateGB(a.warranty_expiry)}
                  <small>
                    {daysLabel(a)}
                    {note ? ` · ${note}` : ''}
                  </small>
                </span>
                <Badge v={a.days_left === null ? 'Ending soon' : a.days_left < 0 ? 'Expired' : a.days_left <= 30 ? 'Ending soon' : 'Covered'} />
                {old || !isAdmin ? (
                  <button type="button" className="op-btn" onClick={() => onOpen(a)}>
                    {old ? 'Plan replacement' : 'View asset'}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="op-btn primary"
                    aria-label={`Extend cover for ${a.name}, ${a.asset_tag}`}
                    disabled={extending || extendPending}
                    onClick={() => onExtend(a)}
                  >
                    {extending ? 'Extending…' : 'Extend 1 year'}
                  </button>
                )}
              </div>
              {extendErr && (
                <p role="alert" className="op-dialog-error">
                  {extendErr}
                </p>
              )}
              </div>
            );
          }}
        />
      )}
      <OpusPagination
        page={page}
        totalPages={pageCount}
        onPageChange={(p) => setPage(p)}
        summary={<>Showing {(page - 1) * 20 + 1}–{Math.min(page * 20, total)} of {total}</>}
      />
    </section>
  );
}

function BucketError({ title, error, onRetry }: { title: string; error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="op-asset-panel">
      <p className="op-asset-panel-title">{title}</p>
      <p className="op-quiet">{error instanceof Error ? error.message : 'Something went wrong while fetching warranty alerts.'}</p>
      <button type="button" className="op-btn" onClick={onRetry}>Retry</button>
    </div>
  );
}

/**
 * Tab strip with the gliding pill. Its own component so the indicator
 * hook mounts together with the tablist — the tablist only renders once
 * loading finishes, and a hook mounted by the parent would measure a
 * null ref and never re-run (leaving the selected tab's text invisible
 * on the transparent full-mode background).
 */
function WarrantyTabs({
  tab,
  motionMode,
  tabRefs,
  onSelect,
  onKeyDown,
}: {
  tab: Tab;
  motionMode: MotionMode;
  tabRefs: React.RefObject<Array<HTMLButtonElement | null>>;
  onSelect: (t: Tab) => void;
  onKeyDown: (e: React.KeyboardEvent, index: number) => void;
}) {
  const tabListRef = useRef<HTMLDivElement | null>(null);
  // One pill glides between the tabs by transform in full mode; the
  // selected tab's own background is the reduced/off fallback (the
  // opus-motion pill binding only transparentizes aria-pressed, so the
  // aria-selected tab transparentizes inline in full mode only).
  useSlidingIndicator(tabListRef, tab);
  return (
    <div role="tablist" aria-label="Warranty views" className="op-choice" ref={tabListRef}>
      <span className="mo-indicator op-choice-pill" data-mo-indicator="" aria-hidden="true" />
      {TABS.map((t, i) => (
        <button
          key={t.id}
          ref={(el) => {
            tabRefs.current[i] = el;
          }}
          type="button"
          role="tab"
          id={`op-warranty-tab-${t.id}`}
          aria-selected={tab === t.id}
          aria-controls={`op-warranty-panel-${t.id}`}
          tabIndex={tab === t.id ? 0 : -1}
          data-mo-key={t.id}
          style={motionMode === 'full' && tab === t.id ? { background: 'transparent' } : undefined}
          onClick={() => onSelect(t.id)}
          onKeyDown={(e) => onKeyDown(e, i)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export default function OpusWarranty() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const { toast, show: showToast, dismiss } = useOpusToast();
  const isAdmin = getCachedUser()?.role === 'ADMIN';

  const expiredQ = useQuery({ queryKey: ['alerts', 'expired'], queryFn: () => getWarrantyAlerts('expired') });
  const expiringQ = useQuery({ queryKey: ['alerts', 'expiring'], queryFn: () => getWarrantyAlerts('expiring') });
  // Enrichment window (owner/site/EOL by asset id); best-effort only.
  const assetsQ = useQuery({
    queryKey: ['assets', 'opus-warranty-window'],
    queryFn: () => listAssets({ limit: 500 }),
    retry: false,
  });
  const assetById = useMemo(() => {
    const m = new Map<string, Asset>();
    for (const a of assetsQ.data?.items ?? []) m.set(a.id, a);
    return m;
  }, [assetsQ.data]);

  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<Tab>('all');
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const motionMode = useMotionMode();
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

  const [extendErrorById, setExtendErrorById] = useState<Map<string, string>>(new Map());
  const extendM = useMutation({
    mutationFn: (a: WarrantyAlert) => extendAssetWarranty(a.id),
    onSuccess: (updated, a) => {
      qc.invalidateQueries({ queryKey: ['alerts'] });
      qc.invalidateQueries({ queryKey: ['assets'] });
      setExtendErrorById((prev) => {
        const next = new Map(prev);
        next.delete(a.id);
        return next;
      });
      showToast(`Cover on ${a.asset_tag} extended by a year`);
      void updated;
    },
    onError: (err, a) => {
      setExtendErrorById((prev) => {
        const next = new Map(prev);
        next.set(a.id, err instanceof Error ? err.message : 'Could not extend cover.');
        return next;
      });
    },
  });

  const [selectedAlert, setSelectedAlert] = useState<WarrantyAlert | null>(null);
  const tagQ = useQuery({
    queryKey: ['asset-by-tag', selectedAlert?.asset_tag],
    queryFn: async () => {
      const res = await listAssets({ search: selectedAlert!.asset_tag, limit: 5 });
      return res.items.find((x) => x.asset_tag === selectedAlert!.asset_tag) ?? null;
    },
    enabled: Boolean(selectedAlert && !assetById.has(selectedAlert.id)),
    retry: false,
  });
  const drawerAsset = selectedAlert
    ? (assetById.get(selectedAlert.id) ?? tagQ.data ?? null)
    : null;

  const loading = expiredQ.isLoading || expiringQ.isLoading;
  const expiredData = expiredQ.data ?? [];
  const expiringData = expiringQ.data ?? [];
  const expiredVisible = tab !== 'expiring';
  const expiringVisible = tab !== 'expired';

  const q = search.trim().toLowerCase();
  const matches = (a: WarrantyAlert) => {
    if (!q) return true;
    const asset = assetById.get(a.id);
    const hay = [a.asset_tag, a.name, asset?.assigned_user_name ?? '', asset?.location_name ?? ''].join(' ').toLowerCase();
    return hay.includes(q);
  };

  const groups = GROUPS.map((g) => {
    if (g.key === 'out') {
      return { ...g, items: expiredVisible ? expiredData.filter(matches) : [] };
    }
    return {
      ...g,
      items: expiringVisible ? expiringData.filter((a) => groupOf(a) === g.key && matches(a)) : [],
    };
  }).filter((g) => g.items.length > 0);

  const hasAlerts = expiredData.length + expiringData.length > 0;
  const hasBucketError =
    (expiredVisible && expiredQ.isError) || (expiringVisible && expiringQ.isError);

  // Header summary: honest counts from the alerts API; the covered/live
  // line uses the enrichment window only when it actually loaded. A device
  // with no warranty_expiry produces no alert, so "no alerts" must list
  // the undated devices instead of claiming everything is covered.
  const deviceWord = (n: number) => (n === 1 ? 'device' : 'devices');
  const liveAssets = (assetsQ.data?.items ?? []).filter((a) => a.status !== 'RETIRED');
  const covered = liveAssets.filter((a) => {
    if (!a.warranty_expiry) return false;
    return Math.ceil((new Date(a.warranty_expiry).getTime() - Date.now()) / 86_400_000) > 90;
  }).length;
  const withoutDate = liveAssets.filter((a) => !a.warranty_expiry).length;
  const alertCount = expiredData.length + expiringData.length;
  const summary = assetsQ.data
    ? liveAssets.length === 0
      ? 'No devices yet.'
      : withoutDate === liveAssets.length
        ? `No warranty dates recorded for ${liveAssets.length} ${deviceWord(liveAssets.length)}.`
        : `${covered} of ${liveAssets.length} ${deviceWord(liveAssets.length)} ${covered === 1 ? 'is' : 'are'} covered for at least three more months${
            withoutDate > 0
              ? `; ${withoutDate} ${deviceWord(withoutDate)} without a warranty date ${withoutDate === 1 ? 'is' : 'are'} not tracked yet`
              : ''
          }.`
    : hasAlerts
      ? `${alertCount} ${alertCount === 1 ? 'asset needs' : 'assets need'} attention in the next 90 days (or are already out of cover).`
      : 'No warranty alerts found. Devices without a warranty date are not tracked here.';

  // No-alerts empty state, derived from the assets window when it loaded:
  // undated devices are named with an Add-dates action into the existing
  // Assets edit flow; "covered" is only claimed when every device has a
  // date more than 90 days out.
  const addDatesAction = (
    <button type="button" className="op-btn primary" onClick={() => nav('/assets')}>
      Add warranty dates
    </button>
  );
  const noAlertsState = !assetsQ.data ? (
    <OpusEmptyState
      icon={ShieldCheck}
      title="No warranty alerts"
      description="No warranty ends in the next 90 days and none is out of cover. Devices without a warranty date don't appear here — add the date in Assets to track them."
      action={addDatesAction}
    />
  ) : liveAssets.length === 0 ? (
    <OpusEmptyState
      icon={ShieldCheck}
      title="No devices yet"
      description="Add a device and its warranty end date in Assets so its cover can be tracked here."
      action={addDatesAction}
    />
  ) : withoutDate > 0 ? (
    <OpusEmptyState
      icon={ShieldCheck}
      title={`No warranty dates recorded for ${withoutDate} ${deviceWord(withoutDate)}`}
      description="Devices without a warranty end date can't be tracked here. Add the date on each device in Assets."
      action={addDatesAction}
    />
  ) : covered === liveAssets.length ? (
    <OpusEmptyState
      icon={ShieldCheck}
      title="All devices are covered for at least three more months"
      description="No warranty ends in the next 90 days."
    />
  ) : (
    <OpusEmptyState
      icon={ShieldCheck}
      title="No warranty alerts"
      description="No warranty ends in the next 90 days and none is out of cover."
    />
  );

  return (
    <div className="op-warranty">
      <header className="op-page-head">
        <div>
          <h1>Warranty</h1>
          <p>{summary}</p>
        </div>
        <div className="op-head-tools">
          <button type="button" className="op-btn" onClick={() => nav('/assets')}>
            <CheckCircle2 aria-hidden="true" /> Open Assets
          </button>
        </div>
      </header>

      {loading ? (
        <p className="op-empty" role="status">Loading warranty alerts…</p>
      ) : (
        <>
          <div className="op-warr-toolbar">
            <Find label="Search asset tag or name" value={search} onChange={setSearch} />
            <WarrantyTabs
              tab={tab}
              motionMode={motionMode}
              tabRefs={tabRefs}
              onSelect={setTab}
              onKeyDown={onTabKeyDown}
            />
          </div>

          <div
            role="tabpanel"
            id={`op-warranty-panel-${tab}`}
            aria-labelledby={`op-warranty-tab-${tab}`}
            tabIndex={0}
          >
            {expiredVisible && expiredQ.isError && (
              <BucketError title="Couldn't load expired warranty alerts" error={expiredQ.error} onRetry={() => void expiredQ.refetch()} />
            )}
            {expiringVisible && expiringQ.isError && (
              <BucketError title="Couldn't load expiring warranty alerts" error={expiringQ.error} onRetry={() => void expiringQ.refetch()} />
            )}

            {groups.length === 0 ? (
              hasBucketError ? null : hasAlerts ? (
                <OpusEmptyState icon={ShieldCheck} title="No matching warranty alerts" description="Clear the search to see everything." onClear={() => setSearch('')} />
              ) : (
                noAlertsState
              )
            ) : (
              groups.map((g, gi) => (
                <GroupSection
                  key={g.key}
                  title={g.title}
                  sub={g.sub}
                  items={g.items}
                  staggerBase={groups.slice(0, gi).reduce((n, prev) => n + Math.min(20, prev.items.length), 0)}
                  assetById={assetById}
                  isAdmin={isAdmin}
                  extendingId={extendM.isPending ? (extendM.variables?.id ?? null) : null}
                  extendPending={extendM.isPending}
                  extendErrorById={extendErrorById}
                  onExtend={(a) => extendM.mutate(a)}
                  onOpen={(a) => setSelectedAlert(a)}
                />
              ))
            )}
          </div>
        </>
      )}

      {selectedAlert && tagQ.isError && !drawerAsset && (
        <div role="alert" className="op-asset-panel">
          <p className="op-asset-panel-title">Couldn’t load {selectedAlert.asset_tag}</p>
          <p className="op-quiet">{tagQ.error instanceof Error ? tagQ.error.message : 'Something went wrong.'}</p>
          <button type="button" className="op-btn" onClick={() => setSelectedAlert(null)}>Dismiss</button>
        </div>
      )}
      {selectedAlert && drawerAsset && (
        <OpusAssetDrawer
          key={drawerAsset.id}
          asset={drawerAsset}
          onClose={() => setSelectedAlert(null)}
          onToast={(m) => showToast(m)}
        />
      )}

      <OpusToast toast={toast} onDismiss={dismiss} />
    </div>
  );
}
