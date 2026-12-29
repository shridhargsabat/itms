import { useEffect, useMemo, useState } from 'react';
import PageHeader from '@/components/PageHeader';
import { Button } from '@/components/Button';
import { useThemeFamily } from '@/views/familyRegistry';
import {
  filterWhatsNewByKind,
  groupWhatsNewByDate,
  humaniseWhatsNewTitle,
  loadWhatsNewManifest,
  type ChangelogKindFilter,
  type WhatsNewItem,
  type WhatsNewManifest,
} from '@/lib/whatsNew';

/**
 * Changelog history page body (/changelog) — every item from the
 * deploy-time manifest (scripts/whats-new.mjs, FULL history by default),
 * grouped by display date newest first, with a client-side kind filter.
 * Shared by views/Changelog.tsx (glass fallback for calm/console/neu/glass)
 * and opus/OpusChangelog.tsx; like WhatsNewSheet it branches its classes
 * on the theme family (op-* under opus, semantic Tailwind tokens elsewhere).
 * Read-only and ungated beyond sign-in: the manifest is a public static
 * file and this page only renders what it contains — missing/empty
 * manifests render the honest empty state, never invented data.
 */

const FILTERS: ChangelogKindFilter[] = ['All', 'Feature', 'Fix', 'Polish'];

export default function ChangelogPage() {
  const family = useThemeFamily();
  const isOpus = family === 'opus';
  const [manifest, setManifest] = useState<WhatsNewManifest | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [filter, setFilter] = useState<ChangelogKindFilter>('All');

  useEffect(() => {
    let live = true;
    void loadWhatsNewManifest().then((m) => {
      if (!live) return;
      setManifest(m);
      // A null manifest means the load FAILED (the loader no longer caches
      // failures, so Retry below re-fetches) — distinct from a genuinely
      // empty manifest, which loads fine with zero items.
      setLoadFailed(m === null);
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [retryNonce]);

  const retryLoad = () => {
    setManifest(null);
    setLoadFailed(false);
    setLoaded(false);
    setRetryNonce((n) => n + 1);
  };

  const items = useMemo(() => manifest?.items ?? [], [manifest]);
  const visible = useMemo(() => filterWhatsNewByKind(items, filter), [items, filter]);
  const groups = useMemo(() => groupWhatsNewByDate(visible), [visible]);
  // Kind filters with zero matches are hidden (e.g. Polish on a manifest
  // with no polish-prefixed titles) instead of rendering an empty result.
  const visibleFilters = useMemo(
    () =>
      FILTERS.filter(
        (f) => f === 'All' || items.some((item) => humaniseWhatsNewTitle(item.title).kind === f),
      ),
    [items],
  );
  const countText = `${visible.length.toLocaleString('en-US')} of ${items.length.toLocaleString('en-US')} change${items.length === 1 ? '' : 's'}${manifest?.build ? ` · build ${manifest.build}` : ''}`;

  const renderItem = (item: WhatsNewItem, i: number) => {
    const { label, kind } = humaniseWhatsNewTitle(item.title);
    return (
      <li
        key={`${item.sha}-${item.pr ?? 'x'}-${i}`}
        className={
          isOpus
            ? 'op-changelog-item'
            : 'flex flex-wrap items-baseline gap-x-2 gap-y-1 py-3 text-sm text-primary'
        }
      >
        <span className={isOpus ? 'op-changelog-label' : 'min-w-0 [overflow-wrap:anywhere]'}>{label}</span>
        {kind && (
          <span
            className={
              isOpus
                ? 'op-changelog-kindchip'
                : 'rounded-full glass-dense px-2 py-0.5 text-xs font-medium text-secondary'
            }
          >
            {kind}
          </span>
        )}
        {item.pr != null && (
          <span className={isOpus ? 'op-changelog-pr' : 'text-xs text-muted'}>#{item.pr}</span>
        )}
      </li>
    );
  };

  const body = (() => {
    if (!loaded) {
      return (
        <p role="status" className={isOpus ? 'op-changelog-loading' : 'text-sm text-secondary'}>
          Loading changes…
        </p>
      );
    }
    if (loadFailed) {
      return (
        <div role="alert" className={isOpus ? 'op-changelog-empty' : 'grid gap-3 text-sm text-secondary'}>
          <p>Couldn&apos;t load change notes. Check your connection and try again.</p>
          {isOpus ? (
            <button type="button" className="op-btn" onClick={retryLoad}>
              Retry
            </button>
          ) : (
            <div>
              <Button variant="secondary" size="sm" onClick={retryLoad}>
                Retry
              </Button>
            </div>
          )}
        </div>
      );
    }
    if (items.length === 0) {
      return (
        <p className={isOpus ? 'op-changelog-empty' : 'text-sm text-secondary'}>No change notes yet.</p>
      );
    }
    if (visible.length === 0) {
      return (
        <p role="status" className={isOpus ? 'op-changelog-empty' : 'text-sm text-secondary'}>
          No matching changes.
        </p>
      );
    }
    return (
      <div className={isOpus ? 'op-changelog-groups' : 'grid gap-6'}>
        {groups.map((group) => (
          <section key={group.label || 'undated'}>
            <h2
              className={
                isOpus
                  ? 'op-changelog-date'
                  : 'mb-1 text-xs font-semibold uppercase tracking-wide text-muted'
              }
            >
              {group.label}
            </h2>
            <ul
              className={
                isOpus
                  ? 'op-changelog-items'
                  : 'grid divide-y divide-[var(--t-edge)]'
              }
            >
              {group.items.map(renderItem)}
            </ul>
          </section>
        ))}
      </div>
    );
  })();

  const filterRow = loaded && items.length > 0 && (
    <div
      className={isOpus ? 'op-changelog-filters' : 'mb-5 flex flex-wrap gap-2'}
      role="group"
      aria-label="Filter changes by type"
    >
      {visibleFilters.map((f) => {
        const active = filter === f;
        return (
          <button
            key={f}
            type="button"
            aria-pressed={active}
            onClick={() => setFilter(f)}
            className={
              isOpus
                ? 'op-changelog-chip'
                : active
                  ? 'min-h-9 rounded-full bg-accent px-3.5 text-sm font-medium text-on-accent outline-none focus-visible:ring-1 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11'
                  : 'min-h-9 rounded-full glass-dense px-3.5 text-sm font-medium text-secondary outline-none focus-visible:ring-1 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11'
            }
          >
            {f}
          </button>
        );
      })}
    </div>
  );

  if (isOpus) {
    return (
      <div className="op-changelog">
        <div className="op-page-head">
          <div style={{ minWidth: 0 }}>
            <h1>Changelog</h1>
            <p>Every change shipped to ITMS</p>
            {loaded && items.length > 0 && (
              <p className="op-changelog-meta" role="status">
                {countText}
              </p>
            )}
          </div>
        </div>
        {filterRow}
        {body}
      </div>
    );
  }

  return (
    <div className="glass-refined mx-auto w-full max-w-3xl">
      <PageHeader title="Changelog" description="Every change shipped to ITMS" />
      {loaded && items.length > 0 && (
        <p className="mb-4 text-xs text-muted" role="status">
          {countText}
        </p>
      )}
      {filterRow}
      <div className="rounded-xl glass-card p-4 sm:p-5">{body}</div>
    </div>
  );
}
