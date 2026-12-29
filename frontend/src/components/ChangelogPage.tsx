import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PageHeader from '@/components/PageHeader';
import { Button } from '@/components/Button';
import { DUR, STAGGER, useMotionMode } from '@/motion';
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

  // Scroll reveal for date groups: ONE shared IntersectionObserver for the
  // whole page, and at most STAGGER.animatedItems (12) groups animate at
  // once — extra intersections queue and release as running reveals finish
  // (one DUR.slow each). Pending groups sit at the fade floor, fully
  // readable; reduced/off render plain sections with no observer at all.
  const motionMode = useMotionMode();
  const [revealedGroups, setRevealedGroups] = useState<ReadonlySet<string>>(new Set());
  const revealedRef = useRef<ReadonlySet<string>>(new Set());
  const groupElsRef = useRef(new Map<string, HTMLElement>());
  const groupRefCallbacksRef = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const activeRevealsRef = useRef(0);
  const revealQueueRef = useRef<string[]>([]);
  const revealTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  const pumpReveals = useCallback(() => {
    while (activeRevealsRef.current < STAGGER.animatedItems && revealQueueRef.current.length > 0) {
      const gid = revealQueueRef.current.shift() as string;
      if (revealedRef.current.has(gid)) continue;
      const next = new Set(revealedRef.current);
      next.add(gid);
      revealedRef.current = next;
      setRevealedGroups(next);
      activeRevealsRef.current += 1;
      revealTimersRef.current.push(
        setTimeout(() => {
          activeRevealsRef.current -= 1;
          pumpReveals();
        }, DUR.slow),
      );
    }
  }, []);

  useEffect(() => {
    if (motionMode !== 'full' || groups.length === 0) return;
    if (typeof IntersectionObserver === 'undefined') {
      // No observer support: reveal everything plainly (never hide content).
      const all = new Set(groups.map((g) => g.label || 'undated'));
      revealedRef.current = all;
      setRevealedGroups(all);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const gid = (entry.target as HTMLElement).dataset.changelogGroup;
          if (!gid || revealedRef.current.has(gid) || revealQueueRef.current.includes(gid)) continue;
          revealQueueRef.current.push(gid);
          io.unobserve(entry.target);
        }
        pumpReveals();
      },
      { threshold: 0.15 },
    );
    for (const group of groups) {
      const gid = group.label || 'undated';
      const el = groupElsRef.current.get(gid);
      if (el && !revealedRef.current.has(gid)) io.observe(el);
    }
    return () => {
      io.disconnect();
      for (const t of revealTimersRef.current) clearTimeout(t);
      revealTimersRef.current = [];
      activeRevealsRef.current = 0;
      revealQueueRef.current = [];
    };
  }, [motionMode, groups, pumpReveals]);

  // Stable per-group ref callbacks: React calls a ref with null ONLY on a
  // real unmount (the identity never changes across re-renders), so
  // forgetting the revealed state here means a group that mounts again
  // after a filter round-trip re-enters through the pending pump under the
  // 12-node cap instead of mounting already carrying mo-reveal outside it.
  const registerGroupEl = (gid: string) => {
    let cb = groupRefCallbacksRef.current.get(gid);
    if (!cb) {
      cb = (el: HTMLElement | null) => {
        if (el) {
          groupElsRef.current.set(gid, el);
          return;
        }
        groupElsRef.current.delete(gid);
        if (!revealedRef.current.has(gid)) return;
        const next = new Set(revealedRef.current);
        next.delete(gid);
        revealedRef.current = next;
        revealQueueRef.current = revealQueueRef.current.filter((q) => q !== gid);
        setRevealedGroups(next);
      };
      groupRefCallbacksRef.current.set(gid, cb);
    }
    return cb;
  };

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
        {groups.map((group) => {
          const gid = group.label || 'undated';
          const isRevealed = revealedGroups.has(gid);
          return (
          <section
            key={group.label || 'undated'}
            ref={registerGroupEl(gid)}
            data-changelog-group={gid}
            data-mo-state={motionMode !== 'full' ? 'static' : isRevealed ? 'revealed' : 'pending'}
            className={motionMode === 'full' && isRevealed ? 'mo-reveal mo-revealed' : undefined}
            style={
              motionMode === 'full' && !isRevealed
                ? { opacity: 'var(--mo-fade-floor)', transform: 'translateY(var(--mo-rise))' }
                : undefined
            }
          >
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
          );
        })}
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
                  ? 'mo-pressable min-h-9 rounded-full bg-accent px-3.5 text-sm font-medium text-on-accent transition-colors duration-[var(--mo-fast)] ease-[var(--mo-ease-standard)] outline-none focus-visible:ring-1 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11'
                  : 'mo-pressable min-h-9 rounded-full glass-dense px-3.5 text-sm font-medium text-secondary transition-colors duration-[var(--mo-fast)] ease-[var(--mo-ease-standard)] outline-none focus-visible:ring-1 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11'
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
