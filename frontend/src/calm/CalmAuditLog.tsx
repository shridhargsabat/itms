import { Fragment, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, ChevronRight, Copy, ScrollText } from 'lucide-react';
import { ApiError, getAuditLog } from '@/api/client';
import Select from '@/components/Select';
import DatePicker from '@/components/DatePicker';
import { cn, formatDate } from '@/lib/utils';
import { useServerPagination } from '@/lib/usePagination';
import PaginationFooter from '@/components/PaginationFooter';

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
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <span data-testid="target-id" title={id} className="calm-mono" style={{ color: 'var(--calm-accent-deep)' }}>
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
        className="calm-iconbtn"
        style={{ minWidth: 28, minHeight: 28, padding: 3 }}
      >
        {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
      </button>
    </span>
  );
}

/** Calm Audit Log — parity with glass views/AuditLog.tsx: client-side
 *  actor/action/target-type/date filters over a 500-event window (the API
 *  has no server filter params), server sort, expandable diff rows, copyable
 *  target IDs, and the distinct-window option derivation. Actor search is
 *  debounced ~300ms into a functional-state update. No CSV export in glass,
 *  so none is offered here. */
export default function CalmAuditLog() {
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
      <button type="button" className="calm-sortbtn" onClick={() => toggleSort(key)} aria-label={`Sort by ${label}`}>
        {label}{sort?.key === key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  );

  const toggleExpanded = (id: string) => setExpandedId((cur) => (cur === id ? null : id));

  return (
    <div style={{ minWidth: 0 }}>
      <div className="calm-top">
        <div>
          <h1>Audit Log</h1>
          <p>{isError ? 'Audit events across the workspace.' : `${total} event${total === 1 ? '' : 's'} — click a row to inspect the diff.`}</p>
        </div>
      </div>

      <div className="calm-filters" style={{ alignItems: 'flex-end' }}>
        <label className="calm-field" htmlFor="calm-audit-actor" style={{ flex: '1 1 160px', maxWidth: 220 }}>
          Actor
          <input
            id="calm-audit-actor" name="actor" type="text"
            className="calm-input"
            value={actorInput}
            onChange={(e) => setActorInput(e.target.value)}
            placeholder="Filter by actor…"
          />
        </label>
        <div className="calm-field" style={{ flex: '0 1 180px' }}>
          <label htmlFor="calm-audit-action">Action</label>
          <Select
            id="calm-audit-action"
            value={action}
            onChange={(v) => { setAction(v); reset(); }}
            className="w-auto"
            options={[{ value: '', label: 'All actions' }, ...actionOptions.map((a) => ({ value: a, label: a }))]}
          />
        </div>
        <div className="calm-field" style={{ flex: '0 1 170px' }}>
          <label htmlFor="calm-audit-target-type">Target type</label>
          <Select
            id="calm-audit-target-type"
            value={targetType}
            onChange={(v) => { setTargetType(v); reset(); }}
            className="w-auto"
            options={[{ value: '', label: 'All types' }, ...targetTypeOptions.map((t) => ({ value: t, label: t }))]}
          />
        </div>
        <label className="calm-field" htmlFor="calm-audit-from" style={{ flex: '0 1 150px' }}>
          From date
          <DatePicker id="calm-audit-from" name="from-date" ariaLabel="From date" value={from} onChange={(v) => { setFrom(v); reset(); }} />
        </label>
        <label className="calm-field" htmlFor="calm-audit-to" style={{ flex: '0 1 150px' }}>
          To date
          <DatePicker id="calm-audit-to" name="to-date" ariaLabel="To date" value={to} onChange={(v) => { setTo(v); reset(); }} />
        </label>
        {hasFilters && (
          <button type="button" onClick={clearFilters} className="calm-btn">Clear</button>
        )}
      </div>

      {/* #278: filtered search covers only the FILTER_WINDOW most recent
          events (no server-side filter params exist) — say so up front. */}
      {hasFilters && (
        <p role="status" className="calm-mut" style={{ fontSize: 12 }}>
          Filters search only the {FILTER_WINDOW} most recent events — older matches won&apos;t appear.
          Clear the filters to browse every event page by page.
        </p>
      )}

      {isLoading && !rows.length ? (
        <div className="calm-panel calm-empty" role="status">Loading audit entries…</div>
      ) : isError ? (
        error instanceof ApiError && error.status === 403 ? (
          <div role="alert" className="calm-panel calm-empty">
            <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>Audit Log isn’t available to your role</p>
            <p style={{ marginTop: 6 }}>You don’t have permission to view the audit log. Ask an administrator if you need access.</p>
          </div>
        ) : (
        <div role="alert" className="calm-panel calm-empty">
          <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>Couldn’t load the audit log.</p>
          <p style={{ margin: '6px 0 12px' }}>{error instanceof Error ? error.message : 'Something went wrong while fetching the audit log.'}</p>
          <button type="button" className="calm-btn" onClick={() => void refetch()}>Retry</button>
        </div>
        )
      ) : rows.length === 0 ? (
        <div className="calm-panel calm-empty">
          <ScrollText className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>{hasFilters ? `No matches among the ${FILTER_WINDOW} most recent events.` : 'No audit entries yet'}</p>
          {!hasFilters && <p style={{ marginTop: 6 }}>Events will appear here as users make changes across the workspace.</p>}
        </div>
      ) : (
        <>
          <div className="calm-tblwrap">
            <div className="calm-tblscroll">
              <table className="calm-tbl calm-tbl-audit">
                <caption className="sr-only">Audit log</caption>
                <thead>
                  <tr>
                    {sortHeader('created_at', 'Time')}
                    {sortHeader('actor_name', 'Actor')}
                    {sortHeader('action', 'Action')}
                    {sortHeader('target_type', 'Target Type')}
                    {sortHeader('target_id', 'Target ID')}
                    <th scope="col"><span className="sr-only">Diff</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((e) => {
                    const expanded = expandedId === e.id;
                    return (
                      <Fragment key={e.id}>
                        <tr
                          tabIndex={0}
                          aria-expanded={expanded}
                          className={expanded ? 'sel' : undefined}
                          onClick={() => toggleExpanded(e.id)}
                          onKeyDown={(ev) => {
                            if (ev.target !== ev.currentTarget) return;
                            if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggleExpanded(e.id); }
                          }}
                        >
                          <td><span className="calm-cell-label">Time: </span><span className="calm-mono">{formatDate(e.created_at)}</span></td>
                          <td><span className="calm-cell-label">Actor: </span>{e.actor_name ?? <span className="calm-mut">system</span>}</td>
                          <td><span className="calm-cell-label">Action: </span>
                            <span
                              title={e.action}
                              className={cn('calm-pill calm-mono calm-action-pill', DESTRUCTIVE_ACTION.test(e.action) ? 'bad' : 'neutral')}
                            >
                              {e.action}
                            </span>
                          </td>
                          <td><span className="calm-cell-label">Target type: </span>{e.target_type}</td>
                          <td><span className="calm-cell-label">Target ID: </span><TargetIdCell id={e.target_id} /></td>
                          <td aria-hidden="true">
                            {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          </td>
                        </tr>
                        {expanded && (
                          <tr key={`${e.id}-diff`} style={{ cursor: 'default' }}>
                            <td colSpan={6} style={{ whiteSpace: 'normal' }}>
                              <pre className="calm-diff">{JSON.stringify(e.diff, null, 2)}</pre>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          <PaginationFooter
            variant="static"
            page={page}
            pageSize={pageSize}
            total={total}
            rowsLength={rows.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </>
      )}
    </div>
  );
}
