import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, ChevronRight, Copy, ScrollText } from 'lucide-react';
import { ApiError, getAuditLog } from '@/api/client';
import DataTable, { type Column, type SortState } from '@/components/DataTable';
import EmptyState from '@/components/EmptyState';
import FilterBar from '@/components/FilterBar';
import PageHeader from '@/components/PageHeader';
import Select from '@/components/Select';
import DatePicker from '@/components/DatePicker';
import { cn, formatDate, inputCls, labelCls } from '@/lib/utils';
import { Button } from '@/components/Button';
import { useServerPagination } from '@/lib/usePagination';
import type { AuditLogEntry } from '@/api/types';

// Backend audit actions are SCREAMING_SNAKE_CASE (e.g. VENDOR_DELETED);
// destructive ones get the red chip treatment.
const DESTRUCTIVE_ACTION = /delete|destroy|revoke|remove/i;

// getAuditLog has no server-side filter params (backend audit.rs accepts
// only limit/offset/sort/order), so filters run client-side. When any filter
// is active we pull a wider window (500 recent events) and paginate the
// matches locally instead of filtering a single server page. #278: that
// window is a hard limit — the UI must say so wherever filtered results (or
// their absence) are shown, never imply a global search.
const FILTER_WINDOW = 500;

async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
    } else {
      // Fallback for non-secure contexts (plain http, older browsers).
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
    <span className="inline-flex items-center gap-1">
      <span data-testid="target-id" title={id} className="whitespace-nowrap font-mono text-xs text-accent">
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
        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-elevated hover:text-primary"
      >
        {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </span>
  );
}

function DiffBlock({ diff }: { diff: Record<string, unknown> }) {
  const lines = JSON.stringify(diff, null, 2).split('\n');
  return (
    <pre className="max-h-72 overflow-auto rounded-lg glass-dense p-3 font-mono text-xs leading-relaxed text-secondary">
      {lines.map((line, i) => {
        const m = line.match(/^(\s*)("[^"]*")(:?)(.*)$/);
        return (
          <span key={i}>
            {m ? (
              <>
                {m[1]}
                <span className="text-accent">{m[2]}</span>
                {m[3]}
                {m[4]}
              </>
            ) : (
              line
            )}
            {i < lines.length - 1 ? '\n' : ''}
          </span>
        );
      })}
    </pre>
  );
}

export default function AuditLog() {
  const { page, pageSize, setPage, setPageSize, reset, offset } = useServerPagination(20);
  const [sort, setSort] = useState<SortState | null>(null);
  const [actor, setActor] = useState('');
  const [action, setAction] = useState('');
  const [targetType, setTargetType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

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
    // Filter keystrokes swap the query key (page window <-> 500-event
    // window) — hold the previous rows so the table never flashes empty.
    placeholderData: (prev) => prev,
  });

  // Any filter change resets to page 1.
  useEffect(() => {
    reset();
  }, [actor, action, targetType, from, to]);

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

  // Select options come from a dedicated 500-event window: the main list
  // query only holds the current 20-row page when idle, so deriving options
  // from it would omit every value not on this page. Union with the current
  // page (a deep page can sit past offset 500, outside the window) and always
  // keep the active selection (it can vanish from the window after a swap).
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
    setActor('');
    setAction('');
    setTargetType('');
    setFrom('');
    setTo('');
  };

  const columns: Column<AuditLogEntry>[] = [
    {
      key: 'created_at',
      header: 'Time',
      sortable: true,
      render: (e) => (
        <span className="whitespace-nowrap font-mono text-xs text-secondary">{formatDate(e.created_at)}</span>
      ),
    },
    {
      key: 'actor_name',
      header: 'Actor',
      sortable: true,
      render: (e) =>
        e.actor_name ?? <span className="text-muted">system</span>,
    },
    {
      key: 'action',
      header: 'Action',
      sortable: true,
      render: (e) => (
        <span
          title={e.action}
          className={cn(
            'inline-block max-w-[180px] truncate rounded px-2 py-0.5 font-mono text-xs',
            DESTRUCTIVE_ACTION.test(e.action)
              ? 'bg-red-500/10 text-red-700 dark:text-red-400'
              : 'bg-elevated text-secondary',
          )}
        >
          {e.action}
        </span>
      ),
    },
    {
      key: 'target_type',
      header: 'Target Type',
      sortable: true,
      render: (e) => <span className="whitespace-nowrap text-xs text-secondary">{e.target_type}</span>,
    },
    {
      key: 'target_id',
      header: 'Target ID',
      sortable: true,
      render: (e) => <TargetIdCell id={e.target_id} />,
    },
    {
      key: 'expand',
      header: '',
      render: (_e, meta) =>
        meta?.expanded ? (
          <ChevronDown className="ml-auto h-4 w-4" />
        ) : (
          <ChevronRight className="ml-auto h-4 w-4" />
        ),
    },
  ];

  return (
    <div className="glass-refined space-y-5">
      <PageHeader
        title="Audit Log"
        description={isError ? 'Audit events across the workspace.' : `${total} event${total === 1 ? '' : 's'} — click a row to inspect the diff.`}
      />

      <FilterBar className="items-end">
        <label htmlFor="audit-actor" className="flex min-w-[140px] flex-1 flex-col gap-1 sm:max-w-[200px] sm:flex-none">
          <span className={labelCls}>Actor</span>
          <input name="actor"
            id="audit-actor"
            type="text"
            value={actor}
            onChange={(e) => setActor(e.target.value)}
            placeholder="Filter by actor…"
            className={inputCls}
          />
        </label>
        <label htmlFor="audit-action" className="flex flex-col gap-1">
          <span className={labelCls}>Action</span>
          <Select
            id="audit-action"
            value={action}
            onChange={setAction}
            className="w-auto min-w-[150px]"
            options={[{ value: '', label: 'All actions' }, ...actionOptions.map((a) => ({ value: a, label: a }))]}
          />
        </label>
        <label htmlFor="audit-target-type" className="flex flex-col gap-1">
          <span className={labelCls}>Target type</span>
          <Select
            id="audit-target-type"
            value={targetType}
            onChange={setTargetType}
            className="w-auto min-w-[140px]"
            options={[
              { value: '', label: 'All types' },
              ...targetTypeOptions.map((t) => ({ value: t, label: t })),
            ]}
          />
        </label>
        <label htmlFor="audit-from" className="flex flex-col gap-1">
          <span className={labelCls}>From date</span>
          <DatePicker name="from-date"
            id="audit-from"
            ariaLabel="From date"
            value={from}
            onChange={setFrom}
          />
        </label>
        <label htmlFor="audit-to" className="flex flex-col gap-1">
          <span className={labelCls}>To date</span>
          <DatePicker name="to-date"
            id="audit-to"
            ariaLabel="To date"
            value={to}
            onChange={setTo}
          />
        </label>
        {hasFilters && (
          <button
            type="button"
            onClick={clearFilters}
            className="inline-flex h-9 items-center rounded-lg px-3 text-sm text-secondary transition-colors hover:bg-elevated hover:text-primary"
          >
            Clear
          </button>
        )}
      </FilterBar>

      {/* #278: filtered search covers only the FILTER_WINDOW most recent
          events (no server-side filter params exist) — say so up front. */}
      {hasFilters && (
        <p role="status" className="text-xs text-muted">
          Filters search only the {FILTER_WINDOW} most recent events — older matches won&apos;t appear.
          Clear the filters to browse every event page by page.
        </p>
      )}

      {/* #277: a 403 (staff-only backend) is a permission state, never an
          empty log; other failures get error + Retry. */}
      {!isLoading && isError && (error instanceof ApiError && error.status === 403 ? (
        <div role="alert" className="rounded-xl glass-card liquid-glass-subcard px-6 py-10 text-center">
          <p className="text-sm font-semibold text-primary">Audit Log isn&apos;t available to your role</p>
          <p className="mt-1 text-xs text-muted">
            You don&apos;t have permission to view the audit log. Ask an administrator if you need access.
          </p>
        </div>
      ) : (
        <div role="alert" className="rounded-xl glass-card liquid-glass-subcard px-6 py-10 text-center">
          <p className="text-sm font-semibold text-primary">Couldn&apos;t load the audit log</p>
          <p className="mt-1 text-xs text-muted">
            {error instanceof Error ? error.message : 'Something went wrong while fetching the audit log.'}
          </p>
          <Button type="button" variant="secondary" size="sm" onClick={() => void refetch()} className="mt-4">
            Retry
          </Button>
        </div>
      ))}

      {!isLoading && !isError && rows.length === 0 && !hasFilters ? (
        <EmptyState
          icon={ScrollText}
          title="No audit entries yet"
          description="Events will appear here as users make changes across the workspace."
        />
      ) : isError ? null : (
        <DataTable
          columns={columns}
          rows={rows}
          total={total}
          page={page}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          sort={sort}
          onSortChange={(s) => {
            setSort(s);
            reset();
          }}
          loading={isLoading}
          emptyMessage={hasFilters ? `No matches among the ${FILTER_WINDOW} most recent events. Clear the filters to browse every event page by page.` : 'No audit entries yet.'}
          caption="Audit log"
          renderExpanded={(e) => <DiffBlock diff={e.diff} />}
        />
      )}
    </div>
  );
}
