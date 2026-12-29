import { Fragment, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronRight, Copy, ScrollText } from 'lucide-react';
import { ApiError, getAuditLog } from '@/api/client';
import Select from '@/components/Select';
import DatePicker from '@/components/DatePicker';
import { formatDate } from '@/lib/utils';
import { formatAuditAction, formatEnumSentence } from '@/lib/formatEnum';
import { useServerPagination } from '@/lib/usePagination';
import { Badge, OpusEmptyState, OpusPagination, plural } from '@/opus/ui';
import { staggerProps, useMotionMode } from '@/motion';

/**
 * Opus Audit Log (F9a, #455) — behaviour ported from the fixed
 * calm/CalmAuditLog.tsx (glass-parity reference only: glass actor search is
 * not debounced). The API has server sort+paginate ONLY, so all five
 * filters (actor/action/target-type/from/to) are client-side over a
 * 500-event window — and the UI says so up front whenever filtering
 * (#278 honesty: never imply a global search). Sort goes to the server
 * with whitelisted keys; rows are held via placeholderData while
 * refetching, never flashed empty. Dense table + pager patterns are the
 * OpusTickets ones (op-tkt-* classes), not a fork.
 */
const DESTRUCTIVE_ACTION = /delete|destroy|revoke|remove/i;
const FILTER_WINDOW = 500;

async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
    } else {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    return true;
  } catch {
    return false;
  }
}

function TargetIdCell({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  const short = id.length > 8 ? `${id.slice(0, 8)}…` : id;
  return (
    <span className="op-audit-targetcell">
      <span data-testid="target-id" title={id} className="op-audit-mono">
        {short}
      </span>
      <button
        type="button"
        aria-label="Copy target ID"
        title="Copy full target ID"
        onClick={(ev) => {
          ev.stopPropagation();
          void copyText(id).then((ok) => {
            if (ok) {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            }
          });
        }}
        className="op-iconbtn op-audit-copybtn"
      >
        {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
      </button>
    </span>
  );
}

export default function OpusAuditLog() {
  const motionMode = useMotionMode();
  const { page, pageSize, setPage, setPageSize, reset, offset } = useServerPagination(20);
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);
  const [actorInput, setActorInput] = useState('');
  const [actor, setActor] = useState('');
  const [action, setAction] = useState('');
  const [targetType, setTargetType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Debounce the free-text actor filter ~300ms; reset to page 1 when it lands.
  useEffect(() => {
    const t = window.setTimeout(() => { setActor(actorInput); setPage(1); }, 300);
    return () => window.clearTimeout(t);
  }, [actorInput]);

  // Filter changes reset to page 1 from their own handlers (actor via the
  // debounce above); no effect needed, so no stale-closure capture.
  const hasFilters = Boolean(actor || action || targetType || from || to);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: [
      'audit',
      { page: hasFilters ? 1 : page, pageSize: hasFilters ? FILTER_WINDOW : pageSize, sort, filtered: hasFilters },
    ],
    queryFn: () =>
      getAuditLog({
        limit: hasFilters ? FILTER_WINDOW : pageSize,
        offset: hasFilters ? 0 : offset,
        sort: sort?.key,
        order: sort?.dir,
      }),
    placeholderData: (prev) => prev,
  });

  const filtered = useMemo(() => {
    const q = actor.trim().toLowerCase();
    return (data?.items ?? []).filter((e) => {
      if (q && !(e.actor_name ?? 'system').toLowerCase().includes(q)) return false;
      if (action && e.action !== action) return false;
      if (targetType && e.target_type !== targetType) return false;
      const day = e.created_at.slice(0, 10);
      if (from && day < from) return false;
      if (to && day > to) return false;
      return true;
    });
  }, [data, actor, action, targetType, from, to]);

  const rows = hasFilters ? filtered.slice((page - 1) * pageSize, page * pageSize) : filtered;
  const total = hasFilters ? filtered.length : (data?.total ?? filtered.length);

  const { data: distinctData } = useQuery({
    queryKey: ['audit', 'distinct'],
    queryFn: () => getAuditLog({ limit: FILTER_WINDOW, offset: 0 }),
  });

  const actionOptions = useMemo(() => {
    const set = new Set([
      ...(distinctData?.items ?? []).map((e) => e.action),
      ...(data?.items ?? []).map((e) => e.action),
    ]);
    if (action) set.add(action);
    return [...set].sort();
  }, [distinctData, data, action]);
  const targetTypeOptions = useMemo(() => {
    const set = new Set([
      ...(distinctData?.items ?? []).map((e) => e.target_type),
      ...(data?.items ?? []).map((e) => e.target_type),
    ]);
    if (targetType) set.add(targetType);
    return [...set].sort();
  }, [distinctData, data, targetType]);

  const clearFilters = () => {
    setActorInput('');
    setActor('');
    setAction('');
    setTargetType('');
    setFrom('');
    setTo('');
    setPage(1);
  };

  const toggleSort = (key: string) => {
    setSort((s) => (s?.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));
    reset();
  };
  const sortHeader = (key: string, label: string) => (
    <th scope="col" aria-sort={sort?.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      <button type="button" className="op-tkt-sortbtn" onClick={() => toggleSort(key)} aria-label={`Sort by ${label}`}>
        {label}{sort?.key === key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  );

  const toggleExpanded = (id: string) => setExpandedId((cur) => (cur === id ? null : id));

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const showFrom = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const showTo = Math.min(total, page * pageSize);

  return (
    <div className="op-audit">
      <div className="op-page-head">
        <div>
          <h1>Audit Log</h1>
          <p>{isError ? 'Audit events across the workspace.' : `${total} event${total === 1 ? '' : 's'} — click a row to inspect the diff.`}</p>
        </div>
      </div>

      <div className="op-audit-filters">
        <label className="op-field op-audit-actorfld" htmlFor="audit-actor">
          <span>Actor</span>
          <input
            id="audit-actor" name="actor" type="text"
            value={actorInput}
            onChange={(e) => setActorInput(e.target.value)}
            placeholder="Filter by actor…"
          />
        </label>
        <div className="op-audit-fld">
          <label htmlFor="audit-action">Action</label>
          <Select
            id="audit-action"
            value={action}
            onChange={(v) => { setAction(v); reset(); }}
            className="w-auto"
            options={[{ value: '', label: 'All actions' }, ...actionOptions.map((a) => ({ value: a, label: formatAuditAction(a) }))]}
          />
        </div>
        <div className="op-audit-fld">
          <label htmlFor="audit-target-type">Target type</label>
          <Select
            id="audit-target-type"
            value={targetType}
            onChange={(v) => { setTargetType(v); reset(); }}
            className="w-auto"
            options={[{ value: '', label: 'All types' }, ...targetTypeOptions.map((t) => ({ value: t, label: formatEnumSentence(t) }))]}
          />
        </div>
        <label className="op-field op-audit-datefld" htmlFor="audit-from">
          <span>From date</span>
          <DatePicker id="audit-from" name="from-date" ariaLabel="From date" value={from} onChange={(v) => { setFrom(v); reset(); }} />
        </label>
        <label className="op-field op-audit-datefld" htmlFor="audit-to">
          <span>To date</span>
          <DatePicker id="audit-to" name="to-date" ariaLabel="To date" value={to} onChange={(v) => { setTo(v); reset(); }} />
        </label>
        {hasFilters && (
          <button type="button" onClick={clearFilters} className="op-btn">Clear</button>
        )}
      </div>

      {/* #278: filtered search covers only the FILTER_WINDOW most recent
          events (no server-side filter params exist) — say so up front. */}
      {hasFilters && (
        <p role="status" className="op-quiet op-audit-scope">
          Filters search only the {FILTER_WINDOW} most recent events — older matches won&apos;t appear.
          Clear the filters to browse every event page by page.
        </p>
      )}

      {isLoading && !rows.length ? (
        <div className="op-asset-panel" role="status">Loading audit entries…</div>
      ) : isError ? (
        error instanceof ApiError && error.status === 403 ? (
          <div role="alert" className="op-asset-panel">
            <p className="op-asset-panel-title">Audit Log isn’t available to your role</p>
            <p>You don’t have permission to view the audit log. Ask an administrator if you need access.</p>
          </div>
        ) : (
        <div role="alert" className="op-asset-panel">
          <p className="op-asset-panel-title">Couldn’t load the audit log.</p>
          <p>{error instanceof Error ? error.message : 'Something went wrong while fetching the audit log.'}</p>
          <button type="button" className="op-btn" onClick={() => void refetch()}>Retry</button>
        </div>
        )
      ) : rows.length === 0 ? (
        <div className="op-asset-panel">
          <OpusEmptyState
            compact
            icon={ScrollText}
            title={hasFilters ? `No matches among the ${FILTER_WINDOW} most recent events` : 'No audit entries yet'}
            description={hasFilters ? 'Try different filters to see other events in the recent window.' : 'Events will appear here as users make changes across the workspace.'}
          />
        </div>
      ) : (
        <>
          {/* No abs-pos sr-only caption/header inside the scroll wrap: an abs-pos
              element at the far-right Diff column escapes the scroll container's
              clipping in Chrome and inflates document scrollWidth (390px probe:
              sw 707 from the Diff span alone). aria-labels carry the names. */}
          <div className="op-tkt-tablewrap">
            <table className="op-tkt-table" aria-label="Audit log">
              <thead>
                <tr>
                  {sortHeader('created_at', 'Time')}
                  {sortHeader('actor_name', 'Actor')}
                  {sortHeader('action', 'Action')}
                  {sortHeader('target_type', 'Target Type')}
                  {sortHeader('target_id', 'Target ID')}
                  <th scope="col" aria-label="Diff" />
                </tr>
              </thead>
              <tbody>
                {rows.map((e, i) => {
                  const expanded = expandedId === e.id;
                  return (
                    <Fragment key={e.id}>
                      <tr
                        {...staggerProps(i)}
                        tabIndex={0}
                        aria-expanded={expanded}
                        className={`op-tkt-row${expanded ? ' on' : ''}`}
                        onClick={() => toggleExpanded(e.id)}
                        onKeyDown={(ev) => {
                          if (ev.target !== ev.currentTarget) return;
                          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggleExpanded(e.id); }
                        }}
                      >
                        <td><span className="op-tkt-num">{formatDate(e.created_at)}</span></td>
                        <td>{e.actor_name ?? <span className="op-quiet">system</span>}</td>
                        <td>
                          <Badge tone={DESTRUCTIVE_ACTION.test(e.action) ? 'danger' : 'neutral'} title={e.action}>
                            {formatAuditAction(e.action)}
                          </Badge>
                        </td>
                        <td><span className="op-tkt-cell" title={e.target_type}>{formatEnumSentence(e.target_type)}</span></td>
                        <td><TargetIdCell id={e.target_id} /></td>
                        <td aria-hidden="true">
                          {/* One chevron, rotated by transform when open
                              (C11) — never icon-swapped. Full mode only:
                              mo-pressable carries the shared transform
                              transition (motion.css), so the glyph
                              actually rotates instead of snapping;
                              reduced/off get no binding and keep the
                              static right-pointing glyph, relying on
                              aria-expanded + the diff. */}
                          <ChevronRight
                            className={`h-4 w-4${motionMode === 'full' ? ' mo-pressable' : ''}`}
                            data-mo-chevron={expanded ? 'open' : 'closed'}
                            style={motionMode === 'full' && expanded ? { transform: 'rotate(90deg)' } : undefined}
                          />
                        </td>
                      </tr>
                      {expanded && (
                        <tr style={{ cursor: 'default' }}>
                          {/* Diff fades in via the shared reveal-sm binding
                              (transform/opacity only — no layout jump). The
                              detail row itself mounts instantly so content
                              is never gated on an animation. */}
                          <td colSpan={6} className={`op-audit-diffcell${motionMode === 'full' ? ' mo-reveal-sm' : ''}`} data-mo-diff={motionMode === 'full' ? '' : undefined}>
                            <p className="op-quiet">
                              Action <span className="op-audit-mono">{e.action}</span> · Target type{' '}
                              <span className="op-audit-mono">{e.target_type}</span>
                            </p>
                            <pre className="op-audit-diff">{JSON.stringify(e.diff, null, 2)}</pre>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <OpusPagination
            page={page}
            totalPages={totalPages}
            onPageChange={(p) => setPage(p)}
            summary={<>Showing {showFrom}–{showTo} of {plural(total, 'event')}</>}
            pageSize={pageSize}
            onPageSizeChange={setPageSize}
          />
        </>
      )}
    </div>
  );
}
